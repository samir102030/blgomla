import { identityKey } from "./catalogueIdentity.js";

export const foldShoppingQuery = (raw) => String(raw ?? "").slice(0, 320).normalize("NFKC").toLowerCase()
  .replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
  .replace(/[\p{M}ـ]/gu, "").replace(/[أإآٱ]/gu, "ا").replace(/[ىي]/gu, "ي")
  .replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
  .replace(/[\s\u200b]+/gu, " ").trim();

const products = [
  ["networkCable", /(?:network|ethernet) cables?|(?:كابل(?:ات)?|سلك|اسلاك) (?:شبكه|نت)|patch cords?/i, ["Network Cables", "Patch Cords"]],
  ["intercom", /\bintercom\b|انتر ?كم|انتركوم/i, ["Video Intercom"]],
  ["recorder", /\b(?:nvr|dvr|recorders?|recording device)\b|(?:جهاز تسجيل|مسجل)(?: كاميرات)?/i, ["NVR Recorders", "DVR Recorders"]],
  ["switch", /\bswitch(?:es)?\b|سويتش(?:ات)?|سوتيش|سوتش|switchat/i, ["PoE Switches", "Managed & Smart Switches", "Unmanaged Switches"]],
  ["router", /\brouters?\b|راوتر(?:ات)?|روتر(?:ات)?/i, ["Wi-Fi Routers", "DSL Modem Routers", "4G/5G Mobile Routers", "Enterprise & Cloud-Managed Routers", "VPN & Load Balance Routers"]],
  ["lock", /\b(?:(?:door|smart) locks?|(?:electric|magnetic) lock)\b|كالون|قفل|اقفال/i, ["Fingerprint Smart Locks", "Face Recognition Smart Locks", "Cat Eye Smart Locks", "Video Intercom Smart Locks", "Hotel Lock Systems"]],
  ["attendance", /time attendance|(?:جهاز |ماكينه )بصمه/i, ["Time Attendance & Fingerprint"]],
  ["accessControl", /access control|اكسس ?كنترول/i, ["Access Control"]],
  ["storage", /\bhdd\b|hard (?:disk|drive)|(?:^| )هارد(?: |$)/i, ["Surveillance Hard Drives", "Internal Hard Drives (HDD)"]],
  ["lens", /\b(?:lens|accessory)\b|عدسه|اكسسوار/i, ["Surveillance Accessories"]],
  ["memory", /\b(?:ram|memory module)\b|رامات/i, ["Memory (RAM)", "Used Memory (RAM)"]],
  ["laptop", /\blaptops?\b|لابتوب|لاب ?توب|لابات/i, ["Business Laptops", "Everyday Laptops", "Gaming Laptops", "MacBooks", "Used Laptops"]],
  ["monitor", /\bmonitors?\b|شاش(?:ه|ات)|(?:^| )shasha(?: |$)/i, ["Office & Home Monitors", "Gaming Monitors", "Professional Monitors", "Used Monitors"]],
  ["camera", /\b(?:cctv|cameras?|cameraat|kamira)\b|كامير(?:ا|ات|ه)|كامر(?:ا|ات|ه)|مراقبه/i, ["IP Cameras", "Analog HD Cameras", "Wi-Fi & Cloud Cameras"]],
];
const compatibilityProducts = [
  ["accessPoint", /access points?|اكسس بوينت/i, ["Access Points & Range Extenders"]],
  ["motherboard", /motherboards?|لوحه ام|ماذر بورد/i, ["Motherboards"]],
  ["processor", /processors?|\bcpu\b|معالج|بروسيسور/i, ["Processors (CPU)", "Used Processors"]],
  ["powerSupply", /power suppl(?:y|ies)|مزود الطاقه|باور سبلاي/i, ["Power Supplies (PSU)", "Power Supply", "Power Adapter"]],
  ["sfpModule", /\bsfp(?:\+)? modules?\b|وحده sfp/i, ["Fiber Optics & Media Converters"]],
  ["indoorStation", /indoor stations?|شاشه انتر ?كم/i, ["Video Intercom"]],
];

const brands = [
  ["Hikvision", /\bhikvis(?:ion|on)\b|ه[اي]يك ?فيجن|هيك ?فيجن/i],
  ["Dahua", /\bdahua\b|داهوا|دهوا/i],
  ["TP-Link", /\btp[ -]?link\b|تي ?بي ?لينك/i],
];

const types = {
  recorder: [
    ["nvr", /\bnvr\b|(?:تسجيل|مسجل)(?: كاميرات)? ip\b/i, ["NVR Recorders"]],
    ["dvr", /\bdvr\b|(?:تسجيل|مسجل)(?: كاميرات)? (?:انالوج|analog)/i, ["DVR Recorders"]],
  ],
  camera: [
    ["ip", /\bip (?:cameras?|cctv)\b|كامير\S* ip\b/i, ["IP Cameras"]],
    ["analog", /\banalog\b|انالوج/i, ["Analog HD Cameras"]],
  ],
  switch: [
    ["poe", /\bpoe\+?(?=\W|$)/i, ["PoE Switches"]],
    ["unmanaged", /\bunmanaged\b|غير مدار/i, ["Unmanaged Switches"]],
    ["managed", /\bmanaged\b|(?:^| )مدار(?: |$)/i, ["Managed & Smart Switches"]],
  ],
};

const values = [
  ["resolutionMP", /(\d+(?:\.\d+)?)\s*(?:mp\b|ميجا(?: ?بكسل)?)/i],
  ["lensMM", /(\d+(?:\.\d+)?)\s*(?:mm\b|مم)(?= |$|[.،])/i],
  ["angleDegrees", /(\d+)\s*(?:°|degrees?\b|درجه)/i],
  ["channels", /(\d+)\s*(?:ch\b|channels?\b|قناه)/i],
  ["poePorts", /(\d+)\s*poe[ -]+ports?\b/i],
  ["ports", /(\d+)\s*(?:ports?\b|بورت|منافذ?)/i],
  ["poeWatts", /(?:poe (?:power )?budget\s*|ميزانيه طاقه )([0-9]+)\s*(?:w\b|وات)/i],
  ["incomingMbps", /(?:incoming bandwidth\s*|عرض نطاق الدخول )([0-9]+)\s*mbps/i],
  ["hddSlots", /(\d+)\s*(?:hdd (?:slots?|bays?)|اماكن للهارد)/i],
  ["maxStorageTB", /(?:supports?\s*|يدعم )(\d+)\s*tb\b/i],
  ["uplinkGbps", /(\d+)\s*(?:gbps|gbit\/s)\s+uplink/i],
  ["cpuGeneration", /(?:gen(?:eration)?\s*|جيل )(\d+)|\b(\d+)(?:st|nd|rd|th) gen\b/i],
  ["vramGB", /(\d+)\s*(?:gb|جيجا)\s*vram\b/i],
  ["ramGB", /(\d+)\s*(?:gb|جيجا)\s*(?:ram\b|رام)|(?:\bram|رام)\s*(\d+)\s*(?:gb|جيجا)/i],
  ["ssdGB", /(\d+(?:\.\d+)?)\s*(gb|tb)\s*ssd\b|\bssd\s*(\d+(?:\.\d+)?)\s*(gb|tb)/i],
  ["displayInches", /(\d+(?:\.\d+)?)\s*(?:inches|inch\b|بوصه|")/i],
  ["refreshHz", /(\d+)\s*(?:hz\b|هرتز)/i],
  ["voltage", /(\d+(?:\.\d+)?)\s*(?:v\b|volts?\b|فولت)/i],
];
const options = [
  ["ipRating", /\b(ip[0-6][0-9])\b/i],
  ["cableGrade", /\b(cat[ -]?[5678][ae]?)\b/i],
  ["poeStandard", /\b(802\.3(?:af|at|bt))\b/i],
  ["cpu", /\b((?:core\s+)?i[3579](?:[- ]\d{4,5}[a-z]{0,3})?|ryzen\s+[3579](?:\s+\d{4}[a-z]{0,3})?)\b/i],
  ["gpu", /\b((?:rtx|gtx|rx)\s*\d{4}(?:\s+ti)?)\b/i],
  ["recordingMode", /\b(continuous|motion[- ]triggered|scheduled) recording\b/i],
  ["lockType", /\b(magnetic|electric strike|mortise) lock\b/i],
  ["installation", /\b(surface[- ]mount|recessed)\b/i],
  ["authentication", /\b(pin|rfid|facial recognition|fingerprint)(?: authentication| access)\b/i],
  ["doorMaterial", /\b(glass|wood|metal) door\b/i],
];
const flags = [
  ["twoWayAudio", /two[- ]way audio|صوت اتجاهين/i],
  ["nightVision", /night vision|تصور بالليل|رويه ليليه/i],
  ["microphone", /built[- ]in (?:mic|microphone)|(?:with|has) (?:a )?mic(?:rophone)?|بصوت|(?:بمايك|بميكروفون)|(?:مايك|ميكروفون) مدمج/i],
  ["outdoor", /\boutdoor\b|خارج(?:ي|يه)|(?:^| )بره(?: |$)|للشارع/i],
  ["wifi", /wi[ -]?fi|واي ?فاي/i],
  ["ptz", /\bptz\b/i],
  ["humanDetection", /human detection|كشف الاشخاص/i],
  ["onvif", /\bonvif\b/i],
  ["poe", /\bpoe\+?(?=\W|$)/i],
  ["gigabit", /\bgigabit\b|جيجابت/i],
  ["sfp", /\bsfp\b/i],
  ["vlan", /\bvlan\b/i],
  ["audio", /audio input|مدخل صوت/i],
  ["phoneAccess", /من الموبايل|from (?:my |a )?(?:phone|mobile)/i],
];
const usages = {
  camera: [/للمحل|(?:^| )محل|(?:for (?:a |my )?)shop|مراقبه|cctv/i, null],
  switch: [/شبكه صغيره|small network/i, "PoE Switches"],
  networkCable: [/للشقه|شقه|apartment/i, "Network Cables"],
  monitor: [/للجيمينج|gaming|جيمينج/i, "Gaming Monitors", /office|للمكتب|شغل مكتبي/i, "Office & Home Monitors"],
  laptop: [/travel|للسفر|سفر/i, "Everyday Laptops", /programming|برمجه|coding/i, "Business Laptops"],
  router: [/شقه كبيره|large apartment/i, null],
  storage: [/للتسجيل|recording/i, "Surveillance Hard Drives"],
  attendance: [/لشركه|للشركه|company/i, null],
  intercom: [/لعماره|للعماره|building/i, null],
};
const preferred = /(?:يفضل|الافضل|prefer(?:ably)?|ideally|would like)\s+([^،,;.]+?)(?=\s+(?:بس لازم|لكن لازم|must have|but requires?)\s|$|[،,;.])/iu;
const conversation = /(?:^| )(?:عايز|عاوز|عاوزه|محتاج|محتاجه|ابحث|دورلي|3ay[ez]?z|3ay[ez]?za|i need|looking for|i want|can you find)(?: |$)/i;
const priceNumber = "(\\d[\\d,٬]*(?:\\.\\d+)?)(?:\\s*(الف|k))?";
const amount = (n, thousands) => Number(n.replace(/[,٬]/g, "")) * (thousands ? 1000 : 1);
const exactRx = (value) => new RegExp("^" + value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");

export function understandCatalogueQuery(raw, { leadingProduct = false } = {}) {
  const query = foldShoppingQuery(raw);
  const subject = query.split(/\b(?:compatible with|works with)\b|مناسب\s*(?:مع|ل)|يتوافق\s*مع/i, 1)[0];
  const inventory = leadingProduct ? [...compatibilityProducts, ...products] : products;
  const inSubject = inventory.filter(([, term]) => term.test(subject));
  const multiwordType = /access control door lock|كاميرا.{0,12}مراقبه/i.test(subject);
  if (leadingProduct && !multiwordType) inSubject.sort((a, b) => subject.search(a[1]) - subject.search(b[1]));
  const product = inSubject[0] ?? inventory.find(([, term]) => term.test(query));
  if (!product) return null;
  const [category, , defaultCategories] = product;
  const usageRules = usages[category] ?? [];
  const usageIndex = usageRules.findIndex((term, index) => index % 2 === 0 && term.test(query));
  const usage = usageIndex < 0 ? null : query.match(usageRules[usageIndex])[0].trim();
  const preferredCategory = usageIndex < 0 ? null : usageRules[usageIndex + 1];
  const soft = query.match(preferred);
  const hard = soft ? query.replace(soft[0], " ") : query;
  const type = types[category]?.find(([, pattern]) => pattern.test(hard));
  const brand = brands.find(([, pattern]) => pattern.test(hard))?.[0] ?? null;
  const softBrand = soft ? brands.find(([, pattern]) => pattern.test(soft[1]))?.[0] : null;
  const matchRange = hard.match(new RegExp("(?:between|من)\\s+" + priceNumber + "\\s*(?:and|to|الي|لحد)\\s+" + priceNumber + "(?=\\s*(?:جنيه|egp|le\\b|$))", "i"));
  const ceiling = hard.match(new RegExp("(?:under|up to|max(?:imum)?|في حدود|بحد اقصي|اقل من|لحد)\\s+" + priceNumber, "i"));
  const floor = hard.match(new RegExp("(?:above|at least|over|اكثر من|اعلي من)\\s+" + priceNumber + "\\s*(?:egp|جنيه|le\\b)", "i"));
  const maxPrice = matchRange ? amount(matchRange[3], matchRange[4]) : ceiling ? amount(ceiling[1], ceiling[2]) : undefined;
  const minPrice = matchRange ? amount(matchRange[1], matchRange[2]) : floor ? amount(floor[1], floor[2]) : undefined;
  const quantity = Number(hard.match(/(?:qty|quantity|كميه|عدد)\s*[:=]?\s*(\d+)|(\d+)\s*(?:pieces|units|قطع|قطعه)(?= |$)/i)?.slice(1).find(Boolean)) || undefined;
  const available = /\bin stock\b|متوفر|متاح|في المخزون/i.test(hard);
  const sort = /cheapest|price low to high|الارخص|اقل سعر/i.test(hard) ? "price_asc"
    : /(?:most expensive|price high to low|الاغلي)/i.test(hard) ? "price_desc"
      : /\bnewest\b|الاحدث/i.test(hard) ? "newest" : /top rated|الاعلي تقييما/i.test(hard) ? "top_rated" : undefined;
  const explicitModel = hard.match(/(?:\bmodel|موديل)\s*[:#]?\s+([a-z\d][\w./-]*\d[\w./-]*)/i)?.[1];
  const explicitSku = hard.match(/\bsku\s*[:#]?\s+([a-z\d][\w./-]*)/i)?.[1];
  const fitting = /\b(?:compatible with|works with|for)\b|(?:مناسب|تشتغل|يشتغل|يتوافق)\s*(?:مع|ل)|يشغل/i.test(hard);
  const cameraCount = Number(hard.match(/(\d+)\s*(?:poe\s+)?(?:كامير\S*|cameras?\b)/i)?.[1]) || undefined;
  const explicitFit = /\b(?:compatible with|works with)\b|(?:مناسب|تشتغل|يشتغل|يتوافق)\s*(?:مع|ل)/i.test(hard);
  const physicalCompatibility = leadingProduct && explicitFit && [
    "camera", "router", "accessPoint", "motherboard", "processor", "powerSupply", "sfpModule", "intercom", "indoorStation",
  ].includes(category);
  const compatibility = (
    physicalCompatibility ||
    category === "switch" && cameraCount ||
    category === "recorder" && /cameras?|كامير/i.test(hard) && (fitting || /\d\s*(?:mp|ميجا)/i.test(hard)) ||
    ["storage", "lens", "memory", "lock", "accessControl"].includes(category) &&
      (fitting || /جهاز تسجيل|recorders?|موديل|model|باب زجاج|glass door/i.test(hard))
  ) ? { targetModel: hard.match(/\b[a-z]{2,}[\w.]*[-/][a-z\d./-]*\d[a-z\d./-]*/i)?.[0] ?? explicitModel, cameraCount } : null;
  const negativeOrAlternative = /\b(?:without|except|not|non-poe|or)\b|(?:^| )(?:بدون|من غير|مش|او)(?: |$)/i.test(hard);
  const tech = (text) => {
    const specs = {};
    const numericText = process.env.CATALOGUE_SEARCH_V4 === "true"
      ? text.replace(/\b[a-z]{2,12}-[a-z0-9][a-z0-9./-]*\d[a-z0-9./-]*\b/gi, " ")
      : text;
    for (const [field, expression] of values) {
      const match = numericText.match(expression);
      if (!match) continue;
      specs[field] = field === "ssdGB" ? Number(match[1] ?? match[3]) * ((match[2] ?? match[4]).toLowerCase() === "tb" ? 1000 : 1)
        : Number(match.slice(1).find(Boolean));
    }
    for (const [field, expression] of options) {
      const match = text.match(expression);
      if (match && (field !== "cableGrade" || category === "networkCable")) {
        specs[field] = field === "cableGrade" ? match[1].replace(/[ -]/g, "") : match[1].toLowerCase().replace(/\s+/g, " ");
      }
    }
    for (const [field, expression] of flags) if (expression.test(text)) specs[field] = true;
    if (/باب زجاج/i.test(text)) specs.doorMaterial = "glass";
    if (specs.twoWayAudio && !/built[- ]in|مدمج/i.test(text)) delete specs.microphone;
    if (specs.poePorts) delete specs.ports;
    return specs;
  };
  const specs = tech(hard);
  const preferences = soft ? tech(soft[1]) : {};
  if (category === "camera" && /واي ?فاي|wi[ -]?fi/i.test(hard)) specs.wifi = true;
  
  if (category === "switch" && type?.[0] === "poe") {
    delete specs.poe;
    if (/\bmanaged\b|(?:^| )مدار(?: |$)/i.test(hard)) specs.managed = true;
    if (/\bunmanaged\b|غير مدار/i.test(hard)) specs.managed = false;
  }
  // A descriptor in the request describes the other device in these cases.
  if (compatibility && category === "recorder" && specs.resolutionMP) {
    specs.supportedCameraMP = { $gte: specs.resolutionMP };
    delete specs.resolutionMP;
  }
  if (compatibility && category === "storage") delete specs.channels;

  const natural = conversation.test(query) || usageIndex >= 0 || /\bfor\s+|(?:^| )لل\p{L}+|مواصفات|specifications|access control door lock|ويرك|شقه/iu.test(query);
  // Catalogue titles from feeds are common pasted references. Route verbose
  // title-like text through RC4 unless the customer is asking a question.
  const titleLike = query.length > 100 || (query.match(/\b[a-z]{1,8}-[\da-z][\w./-]*/gi)?.length && !conversation.test(query) && !compatibility);
  if (titleLike || (!natural && !compatibility && !Object.keys(specs).length &&
      maxPrice === undefined && minPrice === undefined && !available && !quantity && !sort && !explicitSku && !explicitModel)) return null;

  const hardWords = hard.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const catalogueBrand = !brand && !compatibility ? hardWords.join(" ") : null;
  const arabic = /\p{Script=Arabic}/u.test(query);
  const latin = /[a-z]/i.test(query);
  return {
    catalogueBrand, category, categories: type?.[2] ?? defaultCategories, productType: type?.[0] ?? null, brand,
    sku: explicitSku, model: explicitModel, minPrice, maxPrice, quantity, available, sort, usage,
    language: arabic ? latin ? "mixed" : "ar" : "en",
    intent: /مواصفات|specifications/i.test(query) ? "specifications" : compatibility ? "compatibility" : "discovery",
    preferredCategory, preferredBrand: softBrand, specs, preferences, compatibility, negativeOrAlternative,
  };
}

export function understoodSearchPlan(search, categories, brands) {
  const categoryIds = categories.filter(row => search.categories.some(name => exactRx(name).test(row.name))).map(row => row._id);
  const clauses = [{ category: { $in: categoryIds } }];
  const brandPhrase = search.catalogueBrand ? " " + search.catalogueBrand + " " : null;
  const genericBrands = brandPhrase ? brands.filter(row => [row.name, row.nameAr].some(name => {
    const label = foldShoppingQuery(name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return label.length >= 3 && !["the", "for", "abc", "ram", "gaming", "pro", "smart", "network", "camera", "office", "access", "lock", "travel", "cat", "base"].includes(label)
      && brandPhrase.includes(" " + label + " ");
  })) : [];
  const matchingBrand = (brand) => brands.filter(row =>
    [row.name, row.nameAr].some(name => name && (identityKey(name) === identityKey(brand) ||
      brandsDictionaryMatch(brand, foldShoppingQuery(name))))).map(row => row._id);
  if (search.brand && !(search.compatibility && search.category === "recorder")) {
    clauses.push({ brand: { $in: matchingBrand(search.brand) } });
  }
  if (!search.brand && genericBrands.length) clauses.push({ brand: { $in: genericBrands.map(row => row._id) } });
  if (search.model && !search.compatibility) clauses.push({ searchModels: identityKey(search.model) });
  if (search.sku) clauses.push({ searchSku: identityKey(search.sku) });
  if (search.available || search.quantity) clauses.push({ stock: { $gte: search.quantity ?? 1 } });

  const evidence = Object.fromEntries(Object.entries(search.specs).map(([key, value]) => ["searchEvidence.specs." + key, value]));
  const compatibility = search.compatibility;
  let clarification = null;
  if (search.negativeOrAlternative) clarification = "rephrase";
  if (compatibility && !compatibility.targetModel && !(search.specs.doorMaterial && !requiresTargetDevice(search))) clarification ??= search.category === "switch" ? "poeDetails" : "targetModel";
  if (compatibility?.targetModel) {
    evidence["searchEvidence.compatibleWith"] = identityKey(compatibility.targetModel);
    if (search.category === "switch" && compatibility.cameraCount) {
      evidence["searchEvidence.specs.poePorts"] = { $gte: compatibility.cameraCount };
      evidence["searchEvidence.specs.validatedCameraCount"] = { $gte: compatibility.cameraCount };
    }
  }
  const requiresEvidence = Object.keys(evidence).length > 0;
  const liveEvidence = {
    $and: [
      { $ne: [{ $ifNull: ["$sku", ""] }, ""] },
      { $eq: ["$sku", "$searchEvidence.sku"] },
      { $in: ["$searchEvidence.source.type", ["manufacturer", "verified-import"]] },
      { $ne: [{ $ifNull: ["$searchEvidence.source.reference", ""] }, ""] },
    ],
  };
  if (requiresEvidence) clauses.push({ ...evidence, $expr: liveEvidence });
  if (clarification) clauses.push({ _id: { $in: [] } });

  const preferredIds = categories.filter(row => row.name === search.preferredCategory).map(row => row._id);
  const preferredBrands = search.preferredBrand ? matchingBrand(search.preferredBrand) : [];
  const weights = [
    ...preferredIds.length ? [{ $cond: [{ $in: ["$category", preferredIds] }, 2, 0] }] : [],
    ...preferredBrands.length ? [{ $cond: [{ $in: ["$brand", preferredBrands] }, 2, 0] }] : [],
    ...Object.entries(search.preferences).map(([key, value]) => ({
      $cond: [{ $and: [liveEvidence, { $eq: ["$searchEvidence.specs." + key, value] }] }, 1, 0],
    })),
  ];
  return {
    clauses, rank: weights.length ? { $add: weights } : null,
    minPrice: search.minPrice, maxPrice: search.maxPrice, sort: search.sort,
    understood: { ...search, catalogueBrand: undefined }, clarification, requiresEvidence,
  };
}

function brandsDictionaryMatch(brand, name) {
  return brands.find(([canonical]) => canonical === brand)?.[1].test(name) ?? false;
}

function requiresTargetDevice(search) {
  return !["lock", "accessControl"].includes(search.category);
}
