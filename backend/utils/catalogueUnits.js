const arabicDigits = value => String(value ?? "").normalize("NFKC").replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15))
  .replace(/[٫]/g, ".").replace(/[\u064B-\u0652]/g, "");

const resistance = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)\s*(م(?:يجا)?\s*أوم|ميجا\s*اوم|كيلو\s*[أا]وم|[kKmM]?(?:ohms?|Ω)|[أا]وم)(?![\p{L}\d])/iu;
const watts = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?\s*(w(?:atts?)?|وات)(?![\p{L}\d])/iu;
const capacity = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)\s*(mah|ah|مللي?\s*أمبير(?:\s*\/\s*ساعة)?)(?![\p{L}\d])/iu;
const capacitance = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)\s*([µμunp]f|uf|nf|pf|ميكرو\s*فاراد|نانو\s*فاراد|بيكو\s*فاراد)(?![\p{L}\d])/iu;
const voltage = /(?<![\p{L}\d.])(\d+(?:\.\d+)?)\s*(?:v(?:dc|ac)?|فولت)(?![\p{L}\d])/iu;

export function componentClaims(value, family) {
  const input = arabicDigits(value);
  const facts = {};
  if (family === "resistor") {
    const r = input.match(resistance);
    const w = input.match(watts);
    const t = input.match(/(\d+(?:\.\d+)?)\s*%/u);
    if (r) {
      const unit = r[2].toLowerCase();
      facts.resistanceOhms = Number(r[1]) * (/^(?:k|كيلو)/u.test(unit) ? 1_000 : /^(?:m|م)/u.test(unit) ? 1_000_000 : 1);
    }
    if (w && (!w[2] || Number(w[2]) > 0)) facts.resistorWatts = Number(w[1]) / (w[2] ? Number(w[2]) : 1);
    if (t) facts.tolerancePct = Number(t[1]);
  }
  if (family === "capacitor") {
    const c = input.match(capacitance);
    const v = input.match(voltage);
    if (c) {
      const unit = c[2].toLowerCase();
      facts.capacitancePF = Number(c[1]) * (/^(?:u|µ|μ|ميكرو)/u.test(unit) ? 1_000_000 : /^(?:n|نانو)/u.test(unit) ? 1000 : 1);
    }
    if (v) facts.voltage = Number(v[1]);
  }
  if (family === "battery") {
    const c = input.match(capacity);
    const v = input.match(voltage);
    if (c) facts.batteryCapacity = Number(c[1]) * (c[2].toLowerCase() === "ah" ? 1_000 : 1);
    if (v) facts.voltage = Number(v[1]);
  }
  return facts;
}

const schemas = [
  ["resistor", /resist(?:or|ance)|مقاوم[ةه]/iu, ["resistanceOhms","resistorWatts","tolerancePct","packageType"]],
  ["capacitor", /capacit(?:or|ance)|مكثف/iu, ["capacitancePF","voltage","polarity","packageType","temperatureC"]],
  ["battery", /batter(?:y|ies)|بطاري[ةه]/iu, ["batteryCapacity","voltage","chemistry","packQuantity"]],
  ["cctv", /camera|cctv|recorders|surveillance|مراقب/iu, ["resolutionMP","supportedCameraMP","channels","nightVision","outdoor","microphone","wifi"]],
  ["network", /switch|router|network|access point|fiber|شبك/iu, ["ports","poePorts","poeWatts","perPortWatts","uplinkGbps","wifi","poeStandard"]],
  ["compute", /computer|laptop|desktop|motherboard|processor|memory|ram|graphics|gpu/iu, ["cpu","ramGB","ssdGB","gpu","socket","displayInches"]],
  ["storage", /storage|drives|ssd|nas|هارد/iu, ["hddCapacityTB","ssdGB","interface","maximumDiskTB"]],
  ["print", /print|scanner|toner|طابع/iu, ["printDPI","printPagesPerMinute","paperSize","wifi"]],
  ["power", /power|ups|adapter|charg|طاق[ةه]/iu, ["voltage","currentA","outputWatts","polarity","connector"]],
  ["access", /access control|time attendance|intercom|انتركم|بصم[ةه]/iu, ["protocol","voltage","authentication","installation"]],
  ["smartHome", /smart home|smart plug|iot|منزل ذكي/iu, ["protocol","wifi","voltage","currentA"]],
  ["audio", /audio|speaker|headphone|microphone|صوت/iu, ["audioChannels","impedanceOhms","frequencyHz","microphone"]],
  ["display", /monitor|display|television|شاش[ةه]/iu, ["displayInches","refreshHz","resolution","interface"]],
  ["electronicComponent", /electronic|connector|transistor|diode|sensor|terminal|مكون/iu, ["voltage","currentA","packageType","connectorPins"]],
];
export function catalogueAttributeSchema(category) {
  const entry = schemas.find(([, pattern]) => pattern.test(category ?? ""));
  return entry ? { family: entry[0], fields: entry[2] }
    : { family: "general", fields: ["model", "manufacturer", "dimensions", "compatibility"] };
}
