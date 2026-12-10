import { foldShoppingQuery } from "./catalogueUnderstanding.js";
import { componentClaims } from "./catalogueUnits.js";

const aliases = {
  "ادابتور": "Cables & Adapters", "وصلات تحويل": "Cables & Adapters",
  "سويتش poe": "PoE Switches", "سوتش تغذيه شبكه": "PoE Switches",
  "راوتر": "Wi-Fi Routers", "روتر واي فاي": "Wi-Fi Routers", "router": "Wi-Fi Routers",
  "كابل شبكه": "Network Cables", "سلك نت": "Network Cables", "network cable": "Network Cables",
  "لاب توب جيمينج": "Gaming Laptops", "لابتوب للجيمز": "Gaming Laptops",
  "لاب توب للمكتب": "Business Laptops", "لابتوب شغل": "Business Laptops",
  "لوحه ام": "Motherboards", "ماذربورد": "Motherboards",
  "بروسيسور": "Processors (CPU)", "معالج كمبيوتر": "Processors (CPU)",
  "باور سبلاي كمبيوتر": "Power Supplies (PSU)", "مزود طاقه": "Power Supplies (PSU)",
  "اكسس بوينت": "Access Points & Range Extenders", "نقطه وصول": "Access Points & Range Extenders",
  "كابل محول": "Cables & Adapters", "وصله تحويل": "Cables & Adapters", "cable adapter": "Cables & Adapters",
  "pc power supply": "Power Supplies (PSU)",
  "رام كمبيوتر": "Memory (RAM)", "رامات": "Memory (RAM)", "pc ram": "Memory (RAM)",
  "access point": "Access Points & Range Extenders",
  "ip camera": "IP Cameras", "كاميرا اي بي": "IP Cameras",
  "analog camera": "Analog HD Cameras", "كاميرا انالوج": "Analog HD Cameras", "كاميرا مراقبه انالوج": "Analog HD Cameras",
  "gaming laptop": "Gaming Laptops", "business laptop": "Business Laptops",
  "printer": ["Laser Printers", "Inkjet Printers"], "طابعه": ["Laser Printers", "Inkjet Printers"],
  "complete pc": ["Business Desktops", "Gaming Desktops", "All-in-One PCs"],
  "كمبيوتر كامل": ["Business Desktops", "Gaming Desktops", "All-in-One PCs"],
  "cpu": "Processors (CPU)", "هارد مراقبه": "Surveillance Hard Drives", "هارد ريكوردر": "Surveillance Hard Drives",
  "surveillance hard drive": "Surveillance Hard Drives",
  "ريكوردر انالوج": "DVR Recorders", "ريكوردر شبكي": "NVR Recorders",
  "جهاز تسجيل دي في ار": "DVR Recorders", "جهاز تسجيل ان في ار": "NVR Recorders",
  "انتركم فيديو": "Video Intercom", "اكسس كنترول": "Access Control",
  "تحكم دخول": "Access Control", "rechargeable battery": "Rechargeable Batteries", "بطاريه شحن": "Rechargeable Batteries", "بطاريه قابله للشحن": "Rechargeable Batteries",
};
const shoppingPrefix = /^(?:i need|i want|looking for|best|عايز(?: اشتري)?|عاوز|محتاج|بدور (?:علي|على))\s+/iu;
const shoppingSuffix = /\s+(?:للبيت|للشغل|للمحل|للتركيب|للاستخدام الشخصي|للاستعمال اليومي)$/iu;
const budgetSuffix = /\s+(?:في حدود|تحت|اقل من|under|up to|below)\s+(\d{1,9}(?:\.\d{1,2})?)\s*(?:جنيه|egp|ج\.م)?$/iu;

export function catalogueDiscovery(raw, categories) {
  const text = foldShoppingQuery(raw);
  const limit = text.match(budgetSuffix);
  const phrase = (limit ? text.slice(0, limit.index) : text).replace(shoppingPrefix, "").replace(shoppingSuffix, "").trim();
  if (phrase.length < 3) return null;
  const target = Object.hasOwn(aliases, phrase) ? aliases[phrase] : null;
  const matched = categories.filter(row => target ? (Array.isArray(target) ? target.includes(row.name) : row.name === target)
    : [row.name, row.nameAr].some(name => name && foldShoppingQuery(name) === phrase));
  if (!matched.length) return null;
  const maxPrice = limit ? Number(limit[1]) : undefined;
  const strict = /(?:under|below|اقل من)/iu.test(limit?.[0] ?? "");
  return {
    clauses: [{ category: { $in: matched.map(row => row._id) } }],
    maxPrice, maxPriceExclusive: strict,
    understood: { intent: maxPrice !== undefined ? "budget" : "discovery", category: matched[0].name },
    rank: commercialRank(),
  };
}

export function commercialRank(base) {
  const price = { $ifNull: ["$price", 0] };
  return { $add: [
    ...(base ? [base] : []),
    { $cond: [{ $gt: [{ $ifNull: ["$stock", 0] }, 0] }, 3, 0] },
    { $cond: [{ $gt: [price, 0] }, { $divide: [1, { $add: [1, { $divide: [{ $max: [price, 0] }, 1000] }] }] }, 0] },
  ] };
}

export function catalogueComponentQuery(raw, categories) {
  const text = foldShoppingQuery(raw);
  const group = /مقاوم[ةه]|\bresistors?\b/iu.test(text) ? ["resistor", /resistors?|مقاوم[ةه]/iu]
    : /مكثف|\bcapacitors?\b/iu.test(text) ? ["capacitor", /capacitors?|مكثف/iu]
      : /بطاري[ةه]|\bbatter(?:y|ies)\b/iu.test(text) ? ["battery", /batter(?:y|ies)|بطاري[ةه]/iu] : null;
  if (!group) return null;
  const specs = componentClaims(raw, group[0]);
  if (!Object.keys(specs).length) return null;
  const ids = categories.filter(row => group[1].test(row.name) || group[1].test(row.nameAr ?? "")).map(row => row._id);
  return {
    clauses: [{ category: { $in: ids } }], rank: commercialRank(),
    understood: { intent: "specifications", category: group[0], specs },
    knowledge: { requirements: specs, compatibility: null },
    requiresEvidence: true,
  };
}
