import { catalogueProductType } from "./catalogueProductType.js";
import { titleIndex } from "./catalogueTitleIndex.js";
import { catalogueAttributeSchema, componentClaims } from "./catalogueUnits.js";
import { identityKey, modelValues } from "./catalogueIdentity.js";

export const KNOWLEDGE_COLLECTION = "catalogueSearchDocuments";
export const technicalFacetFields = ["poePorts", "resolutionMP", "ramGB", "refreshHz", "hddSlots", "wifi"];
export const knowledgeEnabled = () => process.env.CATALOGUE_KNOWLEDGE_V3 === "true";
const officialHosts = ["tp-link.com", "tapo.com", "hikvision.com", "dahuasecurity.com", "dlink.com", "seagate.com", "westerndigital.com", "intel.com", "amd.com", "asus.com", "lenovo.com", "kingston.com"];
const priorities = { structured: 0, supplier: 1, datasheet: 2, manufacturer: 3, distributor: 4, title: 5, description: 6 };
export const units = {
  poePorts: "ports", ports: "ports", poeWatts: "W", perPortWatts: "W", cameraWatts: "W", uplinkGbps: "Gbps",
  resolutionMP: "MP", supportedCameraMP: "MP", lensMM: "mm", angleDegrees: "°", channels: "channels",
  incomingMbps: "Mbps", hddSlots: "slots", maxStorageTB: "TB", ramGB: "GB", vramGB: "GB",
  ssdGB: "GB", hddCapacityTB: "TB", batteryCapacity: "mAh", cableLengthM: "m", displayInches: "in", refreshHz: "Hz", voltage: "V", resistanceOhms: "Ω", resistorWatts: "W",
  capacitancePF: "pF", tolerancePct: "%", temperatureC: "°C", connectorPins: "pins", packQuantity: "units",
};

export function containsModel(title, model) {
  if (typeof model !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N}./() -]{2,79}$/u.test(model)) return false;
  const literal = model.normalize("NFKC").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Adjacent model suffixes indicate a different product variant.
  return new RegExp(`(?:^|[^\\p{L}\\p{N}-])${literal}(?![\\p{L}\\p{N}-]|\\([A-Z0-9]+\\))`, "iu")
    .test(String(title ?? "").normalize("NFKC"));
}

export function bindingFor(product) {
  return [product.sku ?? "", product.name ?? "", product.nameAr ?? "", product.brand?.toString() ?? "", product.category?.toString() ?? ""];
}

function candidate(field, value, source, productModel, checkedAt, status, confidence) {
  return { field, value, unit: units[field] ?? null, source, productModel, verificationStatus: status, confidence, lastChecked: checkedAt };
}

const numericLabels = {
  "poe ports": ["poePorts", /^(\d+)\s*(?:poe\+?\s*)?(?:ports?)?$/i],
  "ports": ["ports", /^(\d+)\s*(?:ports?)?$/i],
  "poe power budget": ["poeWatts", /^(\d+(?:\.\d+)?)\s*(?:w|watts?)?$/i],
  "ram": ["ramGB", /^(\d+)\s*(?:gb|جيجا)(?:\s*(?:ddr\d|ram))?$/i],
  "resolution": ["resolutionMP", /^(\d+(?:\.\d+)?)\s*(?:mp|megapixels?)$/i],
  "refresh rate": ["refreshHz", /^(\d+)\s*hz$/i],
  "channels": ["channels", /^(\d+)\s*(?:channels?|ch)?$/i],
  "hdd bays": ["hddSlots", /^(\d+)\s*(?:bays?|slots?)?$/i],
};
const boolLabels = { "wi-fi": "wifi", wifi: "wifi", "built-in microphone": "microphone" };

function sellerClaims(product, checkedAt) {
  const output = [];
  const { family } = catalogueAttributeSchema(product.categoryName);
  const add = (field, value, type, reference) => output.push(
    candidate(field, value, { type, reference }, null, checkedAt, "unverified", type === "structured" ? 0.65 : 0.35)
  );
  for (const attribute of Array.isArray(product.attributes) ? product.attributes : []) {
    if (typeof attribute.name !== "string" || typeof attribute.value !== "string") continue;
    const label = attribute.name.trim().normalize("NFKC").toLowerCase().replace(/\s+/g, " ");
    const value = attribute.value.trim().slice(0, 300);
    const reference = `products/${product._id}/attributes`;
    add("structured:" + attribute.name.trim().slice(0, 80), value, "structured", reference);
    if (Object.hasOwn(numericLabels, label)) {
      const [field, expression] = numericLabels[label];
      const match = value.match(expression);
      if (match) add(field, Number(match[1]), "structured", reference);
    } else if (Object.hasOwn(boolLabels, label) && /^(?:yes|no|true|false|نعم|لا)$/i.test(value)) {
      add(boolLabels[label], /^(?:yes|true|نعم)$/i.test(value), "structured", reference);
    }
  }
  const patterns = [
    ["poePorts", /\b(\d+)\s*(?:x\s*)?(?:ports?\s+poe\+?|poe\+?\s+ports?)\b/i],
    ["ramGB", /\b(\d+)\s*gb\s*(?:ddr[345]\s*)?ram\b/i],
    ["resolutionMP", /\b(\d+(?:\.\d+)?)\s*mp\b/i],
    ["channels", /\b(\d+)\s*(?:ch\b|channels?\b)/i],
    ["wifi", /\bwi[ -]?fi\b|واي في|واي فاي/i],
    ["ssdGB", /\b(\d+)\s*gb\s*(?:pcie\s+|nvme\s+|sata\s+)?ssd\b/i],
    ["voltage", /\b(\d+(?:\.\d+)?)\s*v(?:dc|ac)?\b/i],
    ["refreshHz", /\b(\d+)\s*hz\b/i],
    ["hddCapacityTB", /\b(\d+)\s*tb\s*(?:hdd|hard drive)\b/i],
    ["batteryCapacity", /\b(\d+)\s*mah\b/i],
    ["ipRating", /\b(ip[0-6][0-9])\b/i],
    ["cpu", /\b((?:core )?i[3579][- ]\d{4,5}[a-z]{0,3}|ryzen [3579] \d{4}[a-z]{0,3})\b/i],
    ["gpu", /\b((?:rtx|gtx|rx)\s*\d{4}(?:\s+ti)?)\b/i],
  ];
  for (const [type, input] of [["title", `${product.name ?? ""} ${product.nameAr ?? ""}`], ["description", product.description ?? ""]]) {
    for (const [field, value] of Object.entries(componentClaims(input.slice(0, 5000), family))) {
      add(field, value, type, `products/${product._id}/${type}`);
    }
    for (const [field, pattern] of patterns) {
      const match = input.slice(0, 5000).match(pattern);
      if (match) add(field, ["cpu", "gpu", "ipRating", "wifi"].includes(field) ? match[1]?.toLowerCase() ?? true : Number(match[1]), type, `products/${product._id}/${type}`);
    }
  }
  return output;
}

export function reviewedClaims(product, entries) {
  return entries.flatMap(entry => {
    const url = new URL(entry.url);
    const host = url.hostname.toLowerCase();
    if (!product.sku || product.sku !== entry.sku || (!containsModel(product.name, entry.model) && !containsModel(product.nameAr, entry.model))
      || url.protocol !== "https:" || url.username || url.password || !officialHosts.some(domain => host === domain || host.endsWith("." + domain))
      || !["manufacturer", "datasheet"].includes(entry.type) || !entry.locator || !Number.isFinite(Date.parse(entry.checkedAt))) {
      throw new Error(`Review does not match product identity or allowed source: ${product._id}`);
    }
    return Object.entries(entry.specs).map(([field, value]) => {
      const scalar = item => typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item) && item >= 0)
        || (typeof item === "string" && item.length > 0 && item.length <= 100);
      if (!/^[a-z][a-zA-Z0-9]{1,60}$/.test(field) || !(scalar(value) || (Array.isArray(value) && value.length > 0 && value.every(scalar)))) {
        throw new Error(`Invalid reviewed value for ${field}`);
      }
      return candidate(field, value, { type: entry.type, reference: url.href, locator: entry.locator }, entry.model, new Date(entry.checkedAt), "verified", 1);
    });
  });
}

export function resolveClaims(claims) {
  const groups = Map.groupBy(claims, claim => claim.field);
  return Object.fromEntries([...groups].map(([field, group]) => {
    const ordered = group.toSorted((a, b) => priorities[a.source.type] - priorities[b.source.type]);
    const selected = ordered.find(item => item.verificationStatus === "verified") ?? ordered[0];
    const conflicts = ordered.filter(item => JSON.stringify(item.value) !== JSON.stringify(selected.value));
    const status = conflicts.some(item => item.verificationStatus === "verified") && selected.verificationStatus === "verified"
      ? "conflicting" : selected.verificationStatus;
    return [field, { ...selected, verificationStatus: status, conflictingEvidence: conflicts }];
  }));
}

export function buildKnowledgeDocument(product, reviews, checkedAt) {
  const claims = [...sellerClaims(product, checkedAt), ...reviewedClaims(product, reviews)];
  return {
    _id: product._id,
    binding: bindingFor(product),
    ...titleIndex(product),
    productType: catalogueProductType(product),
    attributeSchema: catalogueAttributeSchema(product.categoryName),
    modelKey: reviews.length ? identityKey(reviews[0].model) : undefined,
    catalogue: {
      sku: product.sku, model: reviews[0]?.model ?? product.model ?? modelValues(product.attributes)[0],
      manufacturer: product.manufacturer, brand: product.brand, name: product.name, nameAr: product.nameAr,
      description: product.description, descriptionAr: product.descriptionAr,
      category: product.category, subcategory: product.subcategory,
      price: product.price, stock: product.stock, images: product.images,
      datasheets: [...new Set(reviews.map(entry => entry.url).concat(product.datasheetUrl ?? []))],
      compatibility: product.compatibility,
    },
    claims: resolveClaims(claims),
    updatedAt: checkedAt,
  };
}

function matches(value, expected) {
  if (Array.isArray(value)) return value.some(item => matches(item, expected));
  if (expected && typeof expected === "object") {
    return typeof value === "number" && Object.entries(expected).every(([operator, limit]) => {
      if (operator === "$gte") return value >= limit;
      if (operator === "$lte") return value <= limit;
      if (operator === "$gt") return value > limit;
      return operator === "$lt" && value < limit;
    });
  }
  return value === expected;
}

export function classifyKnowledge(product, document, requirements, compatibility) {
  const current = document && bindingFor(product).every((value, index) => value === document.binding[index]);
  const claims = current ? document.claims : {};
  const legacyEvidence = product.searchEvidence;
  const trustedLegacy = product.sku && legacyEvidence?.sku === product.sku && legacyEvidence.source?.reference
    && ["manufacturer", "verified-import"].includes(legacyEvidence.source.type);
  const valueFor = (field) => {
    const claim = claims[field];
    if (claim?.verificationStatus === "verified") return claim.value;
    if (claim?.verificationStatus === "conflicting") return undefined;
    return trustedLegacy ? legacyEvidence.specs?.[field] : undefined;
  };
  const missing = [];
  const rejected = [];
  const verified = [];
  let hints = 0;
  for (const [field, expected] of Object.entries(requirements)) {
    const value = valueFor(field);
    if (value === undefined) {
      missing.push(field);
      if (matches(claims[field]?.value, expected)) hints++;
    } else (matches(value, expected) ? verified : rejected).push(field);
  }
  if (compatibility) {
    const model = identityKey(compatibility.targetModel);
    const listed = valueFor("compatibleWith");
    const reviewedSupport = Array.isArray(listed) && listed.some(item => identityKey(item) === model);
    const supported = model && (reviewedSupport || trustedLegacy && legacyEvidence.compatibleWith?.includes(model));
    const check = compatibility.cameraCount ? poeCapacity(valueFor, compatibility) : undefined;
    if (check === false) return { classification: "incompatible", missing, rejected: [...rejected, "poeCapacity"], verified, hints };
    // A validated link may prove model support, but it cannot fill missing
    // per-installation PoE throughput or electrical requirements.
    if (!supported || (compatibility.cameraCount && check !== true)) missing.push("compatibility");
    else verified.push("compatibility");
  }
  const classification = rejected.length ? "alternative"
    : missing.length ? (hints || verified.length || compatibility ? "potential" : "noEvidence")
      : verified.length ? "verified" : "noEvidence";
  const facts = classification === "verified" ? Object.fromEntries(technicalFacetFields.flatMap(field => {
    const value = valueFor(field);
    return typeof value === "number" || typeof value === "boolean" ? [[field, value]] : [];
  })) : undefined;
  return { classification, missing, rejected, verified, hints, facts };
}

export function poeCapacity(valueFor, request) {
  const count = request.cameraCount;
  const power = request.cameraWatts;
  const capacity = valueFor("poePorts");
  const budget = valueFor("poeWatts");
  const perPort = valueFor("perPortWatts");
  const standards = valueFor("poeStandard");
  const uplink = valueFor("uplinkGbps");
  if ((Number.isFinite(capacity) && capacity < count)
    || (Number.isFinite(power) && ((Number.isFinite(perPort) && perPort < power) || (Number.isFinite(budget) && budget < power * count)))
    || (request.poeStandard && standards !== undefined && !matches(standards, request.poeStandard))
    || (Number.isFinite(request.cameraMbps) && Number.isFinite(uplink) && uplink * 1000 < request.cameraMbps * count)) return false;
  if ([count, power, capacity, budget, perPort, uplink, request.cameraMbps].every(Number.isFinite)
    && request.poeStandard && standards !== undefined) return true;
  return undefined;
}
