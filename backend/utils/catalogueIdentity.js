// Only a SKU or a structured model attribute can establish an exact identity.
export const identityKey = (value) => String(value ?? "").slice(0, 160)
  .normalize("NFKC")
  .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
  .toLowerCase()
  .replace(/[\s\p{Dash_Punctuation}_]+/gu, "");

const modelLabel = /^(?:model(?: (?:number|no\.?))?|manufacturer model(?: number)?|رقم الموديل|الموديل|موديل)$/iu;

export const modelValues = (attributes) => (Array.isArray(attributes) ? attributes : [])
  .filter(attribute => modelLabel.test(String(attribute?.name ?? "").normalize("NFKC").trim()))
  .map(attribute => String(attribute.value ?? "").trim())
  .filter(Boolean);

export const modelKeys = (attributes) => [...new Set(modelValues(attributes).map(identityKey).filter(Boolean))];

export function exactIdentifier(raw) {
  const value = String(raw ?? "").normalize("NFKC").trim();
  const explicit = /^(sku|model|موديل|الموديل|كود المنتج)\s*[:#]?\s+(.+)$/iu.exec(value)
    ?? /^(sku|model|موديل)\s*[:#]\s*(.+)$/iu.exec(value);
  const token = explicit?.[2] ?? value;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._/\p{Dash_Punctuation}]{1,79}$/u.test(token)
      || (!explicit && !(/\p{L}/u.test(token) && /\p{N}/u.test(token)) && !/^\d{3,12}$/.test(token))) return null;
  return { key: identityKey(token), token, type: explicit ? (/sku|كود/i.test(explicit[1]) ? "sku" : "model") : null };
}

const dirtyModels = "\u0000";

export const advancedSearchEnabled = () => process.env.CATALOGUE_ADVANCED_SEARCH === "true";

export async function exactCatalogueIds(Product, identifier, scope) {
  const { key, token, type } = identifier;
  const terms = [];
  if (type !== "model") terms.push({ sku: { $in: [...new Set([token, token.toUpperCase(), token.toLowerCase()])] } }, { searchSku: key });
  if (type !== "sku") terms.push({ searchModels: { $in: [key, dirtyModels] } });
  const candidates = await Product.find({ ...scope, $or: terms })
    .select("_id sku attributes").lean();
  return candidates.filter(row =>
    (type !== "model" && identityKey(row.sku) === key) ||
    (type !== "sku" && modelKeys(row.attributes).includes(key))
  ).sort((left, right) => Number(identityKey(right.sku) === key) - Number(identityKey(left.sku) === key))
    .map(row => row._id);
}

export function syncIdentityUpdate(update) {
  if (!update || Array.isArray(update)) return;
  delete update.searchEvidence;
  for (const [operator, values] of Object.entries(update)) {
    if (!operator.startsWith("$") || !values || typeof values !== "object") continue;
    for (const field of Object.keys(values)) {
      if (/^searchEvidence(?:\.|$)/.test(field)) delete values[field];
    }
  }
  const fields = { sku: ["searchSku", identityKey], attributes: ["searchModels", modelKeys] };
  for (const [source, [target, normalize]] of Object.entries(fields)) {
    delete update[target];
    for (const [operator, values] of Object.entries(update)) {
      if (operator.startsWith("$") && values && typeof values === "object") {
        for (const field of Object.keys(values)) {
          if (field === target || field.startsWith(target + ".")) delete values[field];
        }
      }
    }
    for (const values of [update, update.$set, update.$setOnInsert]) {
      if (values && Object.hasOwn(values, source)) values[target] = values[source] == null ? undefined : normalize(values[source]);
    }
    if (Object.entries(update).some(([operator, values]) => operator.startsWith("$") &&
      values && typeof values === "object" && Object.keys(values).some(field =>
        field.startsWith(source + ".") || (field === source && !["$set", "$setOnInsert"].includes(operator))))) {
      if (source === "attributes") (update.$set ??= {})[target] = [dirtyModels];
      else (update.$unset ??= {})[target] = "";
    }
  }
}

export function setIdentity(row) {
  row.searchSku = row.sku ? identityKey(row.sku) : undefined;
  row.searchModels = modelKeys(row.attributes);
}
