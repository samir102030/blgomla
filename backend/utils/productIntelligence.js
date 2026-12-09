import { catalogueProductType } from "./catalogueProductType.js";
import { identityKey } from "./catalogueIdentity.js";

// A bare SKU, a capacity, and a code-like colour name are insufficient.
const modelValue = /^(?=.{3,60}$)(?=.*\p{L})(?=.*\d)[\p{L}\d][\p{L}\d./()-]*(?: [\p{L}\d][\p{L}\d./()-]*)?$/u;
const measurement = /^(?:\d+(?:\.\d+)?\s?(?:gb|tb|mb|mah|mp|hz|ghz|mhz|w|v|a|mm|cm|inch|in|kg|ohm)|(?:ddr|ahd|rtx|gtx|rx|hdmi|usb|m|ip)[ -]?\d+|i[3579]-\d+[a-z]*|ryzen\s*[3579])$/iu;
const supportedLabel = /^(?:model(?: number| no\.?)?|part(?: number| no\.?)|mpn|موديل|رقم الموديل|رقم (?:ال)?قطعة)$/iu;
const hasLetters = /[a-z]{2,}/i;
const titleCandidate = /\b(?=[a-z0-9.-]{5,48}\b)(?=[a-z0-9.-]*[a-z])(?=[a-z0-9.-]*\d)[a-z0-9]+(?:-[a-z0-9]+){1,4}\b/gi;
const revisions = /\b(?:hardware\s+version|h\/w\s+ver\.?|rev(?:ision)?\.?)\s*(v?\d+(?:\.\d+)*)\b/iu;

function likelyModel(value) {
  const text = typeof value === "string" ? value.trim().normalize("NFKC") : "";
  return modelValue.test(text) && !measurement.test(text) ? text : null;
}

export function productModelProposal(product) {
  const options = new Map();
  const add = (value, source, confidence) => {
    const model = likelyModel(value);
    if (!model || identityKey(model) === identityKey(product.sku)) return;
    const key = identityKey(model);
    if ((options.get(key)?.confidence ?? 0) < confidence) options.set(key, { model, source, confidence });
  };
  add(product.model, "model", 0.96);
  add(product.manufacturerPartNumber, "manufacturerPartNumber", 0.94);
  for (const entry of product.attributes ?? []) if (supportedLabel.test(String(entry.name ?? "").trim())) {
    add(entry.value, `attributes.${entry.name}`, 0.9);
  }
  for (const [field, text] of [["name", product.name], ["nameAr", product.nameAr], ["description", product.description]]) {
    const line = String(text ?? "").slice(0, 2500);
    const explicit = line.match(/(?:\bmodel(?:\s+(?:no\.?|number))?|موديل)\s*[:#]\s*([\p{L}\d][\p{L}\d.()/\-]{2,59})/iu);
    if (explicit) add(explicit[1], field, 0.82);
    if (field !== "description") for (const match of line.matchAll(titleCandidate)) {
      if (hasLetters.test(match[0]) && !/^\d+[-.]\d+/.test(match[0])) add(match[0], field, 0.55);
    }
  }
  const entries = [...options.values()].sort((a, b) => b.confidence - a.confidence);
  const best = entries[0];
  const conflicting = entries.slice(1).filter(item => item.confidence >= 0.82 || item.confidence === best?.confidence);
  const hardwareRevision = String(product.name ?? "").match(revisions)?.[1] ?? null;
  return {
    proposed: best ?? null,
    alternatives: entries.slice(1),
    status: conflicting.length ? "conflicting" : best ? "review_required" : "unresolved",
    hardwareRevision,
  };
}

export function reviewProduct(product) {
  const model = productModelProposal(product);
  const flags = [];
  if (model.status !== "review_required") flags.push(`model_${model.status}`);
  if (!product.nameAr) flags.push("arabic_title_missing");
  if (!product.brand) flags.push("brand_missing");
  const productType = catalogueProductType(product);
  if (productType.kind === "unclassified" || productType.kind === "usedCompleteOrUnclassified") flags.push("product_type_unconfirmed");
  return {
    model,
    productType,
    flags,
    aliases: { ar: product.nameAr ? [product.nameAr] : [], en: product.name ? [product.name] : [] },
  };
}
