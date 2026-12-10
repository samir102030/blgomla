import { commercialRank } from "./catalogueDiscovery.js";
import { catalogueRank, catalogueSearch } from "./catalogueSearch.js";
import { foldShoppingQuery, understandCatalogueQuery, understoodSearchPlan } from "./catalogueUnderstanding.js";
import { identityKey, modelKeys } from "./catalogueIdentity.js";
import { bindingFor, classifyKnowledge, KNOWLEDGE_COLLECTION, technicalFacetFields } from "./catalogueKnowledge.js";

const wifi = "(?:wi[ -]?fi|واي ?فاي)";
const negation = "(?:بدون|من غير|مش|without|no|not)\\s+";
const dedicatedGPU = "(?:dedicated (?:graphics|gpu)|كارت شاشه خارجي)";
const clarify = /\b(?:compare|versus|vs\.?|better than)\b|مقارنه بين|(?:^| )قارن(?: |$)|احسن من|افضل من/i;
const support = /\b(?:how (?:do|to)|setup guide|troubleshoot|not working)\b|ازاي|كيف |مش شغال|مش شغاله|طريقه (?:ضبط|تشغيل|تركيب)/i;
const replacement = /\breplacement for\b|بديل (?:لـ?|عن)\s*/i;
const preference = /(?:يفضل|الافضل|prefer(?:ably)?|ideally|would like)\s+([^،,;.]+?)(?=\s+(?:بس لازم|لكن لازم|must have|but requires?)\s|$|[،,;.])/iu;
const upperBudget = /(?:اقل من|under|below|less than)\s*\d+/i;
const explicitPoECount = /(\d+)\s*(?:(?:[- ]?(?:منافذ|منفذ|بورت|ports?))\s*(?:من نوع\s*)?poe\b|poe[- ]*ports?\b)/i;
const reasons = {
  comparison: "compareModels", replacement: "replacementModel", support: "supportQuestion",
};

export function understandCatalogueV3(raw) {
  const query = foldShoppingQuery(raw);
  const practicalIntent = support.test(query) ? "support" : clarify.test(query) ? "comparison" : replacement.test(query) ? "replacement" : null;
  if (practicalIntent) {
    return { responseOnly: true, intent: practicalIntent, clarification: reasons[practicalIntent] };
  }
  const preferred = query.match(preference);
  const mandatory = preferred ? query.replace(preferred[0], " ") : query;
  const noWifi = new RegExp(negation + wifi, "i").test(mandatory);
  const noGPU = new RegExp(negation + dedicatedGPU, "i").test(mandatory);
  const hasGPU = !noGPU && new RegExp(dedicatedGPU, "i").test(mandatory);
  const atLeastMP = mandatory.match(/(\d+(?:\.\d+)?)\s*(?:mp\b|ميجا(?: ?بكسل)?)\s*(?:او (?:اعلي|اكثر)|or (?:higher|more)|\+)/i);
  const poe = mandatory.match(explicitPoECount);
  const knownContrast = /\s+(?:مش|not)\s+(?:اكتر|اكثر|more|\d+\s*(?:منافذ|منفذ|ports?)\s*(?:اجمالي|total))(?=\s|$|[.،])/ig;
  const simplifiedHard = mandatory.replace(knownContrast, "").replace(/(?:او (?:اعلي|اكثر)|or (?:higher|more))/ig, "")
    .replace(new RegExp(negation + wifi, "ig"), "wifi")
    .replace(new RegExp(negation + dedicatedGPU, "ig"), "")
    .replace(new RegExp(dedicatedGPU, "ig"), "");
  const simplified = !preferred ? simplifiedHard
    : simplifiedHard.trim() === mandatory.trim() ? query : simplifiedHard + ", " + preferred[0];
  const special = noWifi || noGPU || hasGPU || atLeastMP || poe;
  const plan = understandCatalogueQuery(special ? `عايز ${simplified}` : simplified, { leadingProduct: true });
  if (!plan) return null;
  if (preferred && new RegExp(dedicatedGPU, "i").test(preferred[1])) {
    plan.preferences.dedicatedGPU = !new RegExp(negation + dedicatedGPU, "i").test(preferred[1]);
  }
  if (noWifi) plan.specs.wifi = false;
  if (noGPU || hasGPU) plan.specs.dedicatedGPU = hasGPU;
  if (atLeastMP) plan.specs.resolutionMP = { $gte: Number(atLeastMP[1]) };
  if (poe && plan.category === "switch") {
    delete plan.specs.ports;
    plan.specs.poePorts = Number(poe[1]);
  }
  if (process.env.CATALOGUE_SEARCH_V4 === "true") {
    if (plan.category === "camera" && /تعمل بالليل|تصور بالليل|night vision|رويه ليليه/iu.test(mandatory)) plan.specs.nightVision = true;
    if (plan.category === "camera" && /صوت وصوره|تسجل صوت|تسجيل صوت|records? audio/iu.test(mandatory)) plan.specs.microphone = true;
    if (plan.category === "recorder" && plan.compatibility?.cameraCount) plan.specs.channels = { $gte: plan.compatibility.cameraCount };
    if (plan.category === "switch" && !plan.specs.poeWatts) {
      const budget = mandatory.match(/(?:ميزانيه (?:طاقه|قدره)|poe budget)\s*(\d+(?:\.\d+)?)\s*(?:وات|w)/iu);
      if (budget) plan.specs.poeWatts = { $gte: Number(budget[1]) };
    }
  }
  if (plan.compatibility?.cameraCount && plan.category === "switch") {
    plan.specs.poePorts = { $gte: plan.compatibility.cameraCount };
    const watts = query.match(/(\d+(?:\.\d+)?)\s*(?:وات|w)\s*(?:لكل كاميرا|per camera)/i);
    const bitrate = query.match(/(\d+(?:\.\d+)?)\s*mbps\s*(?:لكل كاميرا|per camera)/i);
    if (watts) plan.compatibility.cameraWatts = Number(watts[1]);
    if (bitrate) plan.compatibility.cameraMbps = Number(bitrate[1]);
    if (plan.specs.poeStandard) plan.compatibility.poeStandard = plan.specs.poeStandard;
  }
  if (plan.maxPrice !== undefined && upperBudget.test(mandatory)) plan.maxPriceExclusive = true;
  const arabic = /\p{Script=Arabic}/u.test(query);
  plan.language = arabic ? /[a-z]/i.test(query) ? "mixed" : "ar" : "en";
  plan.intent = plan.compatibility ? "compatibility" : Object.keys(plan.specs).length ? "specifications"
    : plan.available ? "availability" : plan.maxPrice !== undefined ? "budget" : plan.usage ? "useCase" : plan.intent;
  return plan;
}

export function v3SearchPlan(parsed, categories, brands) {
  if (parsed.responseOnly) return {
    clauses: [{ _id: { $in: [] } }], exact: null, understood: { intent: parsed.intent }, clarification: parsed.clarification, rank: null,
  };
  const plan = understoodSearchPlan(parsed, categories, brands);
  if (plan.clarification === "rephrase") return plan;
  if (plan.requiresEvidence || parsed.compatibility) {
    // The final two clauses in the Phase 8 planner can be the trusted
    // evidence match and clarification guard. V3 evaluates them per product
    // and keeps the common inventory, category and brand predicates.
    plan.clauses = plan.clauses.filter(clause => !clause.$expr && !clause._id);
    plan.knowledge = { requirements: parsed.specs, compatibility: parsed.compatibility };
  }
  plan.maxPriceExclusive = parsed.maxPriceExclusive;
  const baseRank = plan.rank;
  plan.rank = {
    $add: [
      ...(plan.rank ? [plan.rank] : []),
      { $cond: [{ $gt: [{ $ifNull: ["$stock", 0] }, 0] }, 3, 0] },
      { $cond: [{ $gt: [{ $ifNull: ["$price", 0] }, 0] }, 1, 0] },
    ],
  };
  if (process.env.CATALOGUE_SEARCH_V4 === "true") plan.rank = commercialRank(baseRank);
  return plan;
}

const titleChars = {
  ا: "[اأإآٱ]", أ: "[اأإآٱ]", إ: "[اأإآٱ]", آ: "[اأإآٱ]",
  ي: "[يى]", ى: "[يى]", ة: "[ةه]", ه: "[ةه]",
};
export function rankBilingualTitle(raw, previous) {
  const title = String(raw ?? "").normalize("NFKC").trim();
  if (title.length > 320 || !/\p{Script=Arabic}/u.test(title)) return previous;
  const tokens = title.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (tokens.length < 3) return previous;
  const pattern = tokens.map(token => [...token].map(char => {
    const digit = "0123456789".indexOf(char);
    if (digit >= 0) return `[${char}${"٠١٢٣٤٥٦٧٨٩"[digit]}${"۰۱۲۳۴۵۶۷۸۹"[digit]}]`;
    if (/[٠-٩۰-۹]/u.test(char)) {
      const n = char.charCodeAt(0) & 15;
      return `[${n}${"٠١٢٣٤٥٦٧٨٩"[n]}${"۰۱۲۳۴۵۶۷۸۹"[n]}]`;
    }
    return (titleChars[char] ?? char) + "[\\p{M}ـ]*";
  }).join("")).join("[\\p{P}\\s]+");
  const match = {
    $regexMatch: {
      input: { $ifNull: ["$nameAr", ""] }, regex: `^[\\p{P}\\s]*${pattern}[\\p{P}\\s]*$`, options: "i",
    },
  };
  return { $add: [previous ?? catalogueRank(catalogueSearch(raw)), { $cond: [match, 120, 0] }] };
}

export async function classifyCatalogueCandidates(Product, filter, context) {
  const result = { counts: { verified: 0, potential: 0, alternative: 0, incompatible: 0, noEvidence: 0 }, ids: [], potential: [], alternatives: [] };
  const verifiedFacts = [];
  const fields = new Set([...Object.keys(context.requirements), ...technicalFacetFields,
    "compatibleWith", "poePorts", "poeWatts", "perPortWatts", "poeStandard", "uplinkGbps"]);
  const knowledgeProjection = Object.fromEntries([...fields].map(field => ["claims." + field, 1]));
  // Keep the catalogue predicates ahead of the indexed per-product lookup.
  const cursor = Product.aggregate([
    { $match: filter },
    { $project: { sku: 1, name: 1, nameAr: 1, brand: 1, category: 1, price: 1, stock: 1, searchEvidence: 1 } },
    { $lookup: {
      from: KNOWLEDGE_COLLECTION, localField: "_id", foreignField: "_id",
      pipeline: [{ $project: { binding: 1, ...knowledgeProjection } }], as: "catalogueKnowledge",
    } },
  ]).cursor({ batchSize: 150 });
  for await (const row of cursor) {
    const classified = classifyKnowledge(row, row.catalogueKnowledge[0], context.requirements, context.compatibility);
    result.counts[classified.classification]++;
    if (classified.classification === "verified") {
      verifiedFacts.push(classified.facts);
      const selected = context.selected;
      if (!selected || classified.facts[selected.field] === selected.value) result.ids.push(row._id);
    }
    if (!context.selected && classified.classification === "alternative" && classified.rejected.length === 1 && result.alternatives.length < 6) {
      result.alternatives.push({ productId: row._id, missing: classified.rejected });
    }
    if (!context.selected && classified.classification === "potential") {
      result.potential.push({
        productId: row._id, score: classified.verified.length * 20 + classified.hints * 3 + Number(row.stock > 0),
        missing: classified.missing,
      });
    }
  }
  result.potential.sort((a, b) => b.score - a.score || String(a.productId).localeCompare(String(b.productId)));
  result.filters = technicalFacetFields.flatMap(field => {
    if (verifiedFacts.length < 2 || !verifiedFacts.every(facts => Object.hasOwn(facts, field))) return [];
    const values = Map.groupBy(verifiedFacts, facts => facts[field]);
    if (values.size < 2 || values.size > 20) return [];
    return [{ field, values: [...values].sort(([a], [b]) => Number(a) - Number(b))
      .map(([value, rows]) => ({ value, count: rows.length })) }];
  });
  result.potential = result.potential.slice(0, 12).map(({ productId, missing }) => ({ productId, missing }));
  return result;
}

export async function partialIdentityIds(Product, raw, scope, { exact = false } = {}) {
  const token = String(raw).trim().normalize("NFKC");
  if (!/^[a-z][a-z0-9-]{2,39}$/i.test(token) || !/[0-9]/.test(token)) return [];
  const prefix = identityKey(token);
  const range = exact ? prefix : { $gte: prefix, $lt: prefix + "\uffff" };
  const documents = await Product.db.db.collection(KNOWLEDGE_COLLECTION).find({ modelKey: range }, {
    projection: { binding: 1 },
  }).limit(32).toArray();
  const reviewed = new Map(documents.map(document => [String(document._id), document.binding]));
  const direct = [{ searchSku: range }, { searchModels: range }];
  if (documents.length) direct.push({ _id: { $in: documents.map(document => document._id) } });
  const rows = await Product.find({ ...scope, $or: direct }).select("_id sku name nameAr brand category attributes").limit(48).lean();
  return rows.filter(row =>
    (exact ? identityKey(row.sku) === prefix : identityKey(row.sku).startsWith(prefix))
      || modelKeys(row.attributes).some(key => exact ? key === prefix : key.startsWith(prefix))
      || bindingFor(row).every((field, index) => field === reviewed.get(String(row._id))?.[index])
  ).map(row => row._id);
}

export function parseTechnicalFilter(raw) {
  if (typeof raw !== "string") return null;
  const match = /^([a-zA-Z]+):(true|false|[0-9]{1,8}(?:\.[0-9]{1,3})?)$/.exec(raw);
  if (!match || !technicalFacetFields.includes(match[1])) return null;
  const boolean = match[2] === "true" || match[2] === "false";
  if ((match[1] === "wifi") !== boolean) return null;
  return { field: match[1], value: boolean ? match[2] === "true" : Number(match[2]) };
}
