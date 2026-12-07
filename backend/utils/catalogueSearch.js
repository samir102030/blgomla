import { catalogueIntentClauses, extractCatalogueIntent } from "./catalogueIntent.js";

const aliases = [
  ["camera", "cameras", "كاميرا", "كاميرة", "كاميرات", "كامره", "كامرة", "كميرا", "كميرات"],
  ["laptop", "laptops", "لابتوب", "لاب توب"],
  ["router", "routers", "راوتر", "راوترات"],
  ["monitor", "monitors", "شاشه", "شاشة", "شاشات"],
  ["cable", "cables", "كابل", "كابلات", "كيبل", "كيبلات"],
  ["printer", "printers", "طابعه", "طابعة", "طابعات"],
  ["switch", "switches", "سويتش", "سويتشات"],
  ["keyboard", "keyboards", "كيبورد", "كيبوردات"],
];

const brandAliases = [
  ["hikvision", "هيك فيجن", "هيكفيجن", "هايك فيجن", "هايكفيجن"],
  ["dahua", "داهوا"],
  ["tp-link", "tp link", "tplink", "تي بي لينك", "تي بي لنك"],
  ["zkteco", "zk teco", "زد كي تيكو", "زدكيتيكو"],
];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const boundary = "[^\\p{L}\\p{N}]";

const arLetters = { ا: "[اأإآٱ]", ي: "[يى]", ه: "[هة]" };
const fold = (text) => String(text ?? "").trim().slice(0, 160).normalize("NFKC").toLowerCase()
  .replace(/[ً-ْـ]/g, "")
  .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
  .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
  .replace(/لاب\s+توب/g, "لابتوب");

const terms = new Map(aliases.map(group => group.map(fold)).flatMap(group => group.map(word => [word, group])));
const brandTerms = brandAliases.map(group => group.map(fold));
const termPattern = (text) => [...text].map((char) => {
  if (char === " ") return "\\s+";
  if (/[\u0621-\u064a]/.test(char)) return (arLetters[char] || escape(char)) + "[ً-ْـ]*";
  return escape(char);
}).join("");

const word = (value, prefix = false) =>
  new RegExp(`(?:^|${boundary})(?:${value})${prefix ? "" : `(?=$|${boundary})`}`, "iu");
const compactKey = (text) => text.replace(/[^a-z0-9]/g, "");
const isModel = (text) => /^[a-z0-9 -]{5,26}$/.test(text) && /[a-z]/.test(text) && /\d/.test(text);
const modelPattern = (term) => [...compactKey(term)].map(escape).join("[\\s-]?");

function oneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  const index = [...a].findIndex((char, i) => char !== b[i]);
  const i = index === -1 ? a.length : index;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  const longer = a.length > b.length ? a : b;
  const shorter = a.length > b.length ? b : a;
  return longer.slice(i + 1) === shorter.slice(i);
}

const pattern = (term) => {
  if (term === "recorder") return "recorder|nvr|dvr|xvr";
  if (term === "attendance") return "attendance|fingerprint|بصمه|بصمة";
  const key = term.startsWith("ال") && terms.has(term.slice(2)) ? term.slice(2) : term;
  const alternatives = brandTerms.find(group => group.includes(key)) ?? terms.get(key) ?? [term];
  const names = [...new Set(alternatives.map(fold))].map((name) =>
    (/[\u0600-\u06ff]/.test(name) ? "(?:ال)?" : "") + termPattern(name));
  if (isModel(term)) names.push(modelPattern(term));
  return names.join("|");
};

export function catalogueSearch(raw, { autocomplete = false } = {}) {
  const text = fold(raw);
  const intent = extractCatalogueIntent(text);
  let spaced = intent.terms;
  for (const group of brandTerms) {
    for (const alias of [...group].sort((a, b) => b.length - a.length)) {
      spaced = spaced.replace(new RegExp(`(^|\\s)${escape(alias)}(?=\\s|$)`, "gu"), `$1${group[0]}`);
    }
  }
  const words = spaced.split(/\s+/).filter(Boolean).map((value) => {
    if (!/^[a-z]{6,24}$/.test(value)) return value;
    const found = brandTerms.filter(group => /^[a-z]{6,24}$/.test(group[0]) && oneEdit(value, group[0]));
    return found.length === 1 ? found[0][0] : value;
  });
  const distinct = [...new Set(words)].slice(0, 6);
  const patterns = distinct.map(pattern);
  const model = words.length === 1 && isModel(words[0]) ? word(modelPattern(words[0])) : null;
  return {
    tokens: patterns.map((value, index) => word(value, autocomplete && index === patterns.length - 1)),
    departments: patterns.map((value) => new RegExp(`^(?:${value})$`, "iu")),
    technical: distinct.map(value => isModel(value) || /^\d+(?:mp|gb|tb|port|ch|w|mm)$/i.test(value)),
    phrase: words.length ? word(words.slice(0, 6).map(pattern).join("\\s+")) : null,
    model,
    maxPrice: intent.filters.maxPrice,
    intent,
    exact: new RegExp(`^${escape(text)}$`, "i"),
    partial: new RegExp(escape(text), "i"),
  };
}

export function productSearchClauses(search, departments = [], brands = [], { includeDescription = false } = {}) {
  const lexical = search.tokens.map((token, index) => {
    const label = search.departments[index];
    const ids = (entries, regex) => entries.filter(({ name, nameAr }) =>
      regex.test(name ?? "") || regex.test(nameAr ?? "")).map(({ _id }) => _id);
    const categoryIds = ids(departments, label);
    const brandIds = ids(brands, token);
    const sku = search.tokens.length === 1 && !Object.keys(search.intent.filters).length ? search.partial : token;
    return { $or: [
      { name: token }, { nameAr: token }, { sku },
      ...(search.model ? [{ sku: search.model }] : []),
      ...(categoryIds.length ? [{ category: { $in: categoryIds } }] : []),
      ...(brandIds.length ? [{ brand: { $in: brandIds } }] : []),
      ...(search.technical[index] ? [{ "attributes.value": token }, { features: token }] : []),
      ...(includeDescription || search.technical[index] ? [{ description: token }, { descriptionAr: token }] : []),
    ] };
  });
  return [...lexical, ...catalogueIntentClauses(search.intent.filters, departments)];
}

export function catalogueRank(search) {
  const match = (field, regex) => ({
    $regexMatch: { input: { $ifNull: [`$${field}`, ""] }, regex: regex.source, options: "i" },
  });
  const onTitle = (regex) => ({ $or: [match("name", regex), match("nameAr", regex)] });
  const weight = (condition, score) => ({ $cond: [condition, score, 0] });
  return { $add: [
    ...(search.model ? [weight(onTitle(search.model), 100)] : []),
    weight(match("sku", search.exact), 180),
    weight(onTitle(search.exact), 40),
    ...(search.phrase ? [weight(onTitle(search.phrase), 20)] : []),
    ...search.tokens.map((regex) => weight(onTitle(regex), 3)),
  ] };
}
