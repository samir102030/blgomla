// Match explicit descriptions of what is sold, not incidental component names
// in a complete device's list of specifications.
const rules = [
  ["laptopPart", /\b(?:housing|replacement (?:keyboard|battery|screen)|laptop (?:charger|power adapter|hinge|shell)|laptop (?:case|cover|bag)|(?:keyboard|battery|lcd|screen) for (?:a )?(?:laptop|dell|hp|lenovo|asus))\b|شاسيه لابتوب|قطع غيار لابتوب|جراب لابتوب/iu],
  ["cameraAccessory", /\b(?:camera (?:mount|bracket|stand)|(?:mount|bracket|stand) for (?:a )?camera|camera junction box)\b|حامل كاميرا|قاعده كاميرا/iu],
  ["printerConsumable", /\b(?:toner cartridge|ink cartridge|ink bottle|drum unit)\b|خرطوشه حبر/iu],
  ["recorderAccessory", /^(?:HDD|Hard Drive|هارد(?: ديسك)?)\b|\b(?:HDD|hard drive) for (?:a )?(?:NVR|DVR|recorder)\b/iu],
  ["routerAccessory", /\b(?:power adapter|power supply|charger) for (?:a )?(?:router|modem)|\brouter (?:power supply|adapter|charger)\b|ادابتور راوتر/iu],
];
const typeAliases = {
  laptop: ["laptopPart"],
  camera: ["cameraAccessory"],
  printer: ["printerConsumable"],
  router: ["routerAccessory"],
  recorder: ["recorderAccessory"],
};
export function catalogueProductType(product) {
  const title = [product.name, product.nameAr].filter(Boolean).join(" ").normalize("NFKC");
  const specific = rules.find(([, pattern]) => pattern.test(title));
  const used = /\b(?:used|refurbished|pre-owned)\b|مستعمل|مجدد/iu.test(title);
  if (specific) return { kind: used && specific[0] === "laptopPart" ? "usedSparePart" : "nonDevice", role: specific[0] };
  if (/\b(?:bundle|kit|combo)\b|طقم|باقه/iu.test(title)) return { kind: "bundle", role: null };
  if (/\b(?:capacitor|transistor|resistor|integrated circuit|smd)\b|مقاوم[هة]|مكثف/iu.test(title)) {
    return { kind: "electronicComponent", role: null };
  }
  return { kind: used ? "usedCompleteOrUnclassified" : "unclassified", role: null };
}

const accessoryIntent = /\b(?:replacement|parts?|accessor(?:y|ies)|charger|adapter|housing|mount|cartridge|toner)\b|قطعه غيار|قطع غيار|حامل|جراب|خرطوشه/iu;
const explicitAccessPoint = /\baccess points?\b|اكسس بوينت|أكسس بوينت|نقط[هة] وصول/iu;
const rangeExtender = /\b(?:range extenders?|wi[ -]?fi extenders?|wireless repeaters?)\b|مقوي (?:شبكه|واي فاي)/iu;
export function deviceExclusion(raw, family) {
  if (family === "accessPoint" && !/\b(?:extenders?|repeaters?)\b|مقوي/iu.test(raw)) {
    if (!explicitAccessPoint.test(raw)) return null;
    return { $nor: [{ $and: [{ $or: [{ name: rangeExtender }, { nameAr: rangeExtender }] },
      { $nor: [{ name: explicitAccessPoint }, { nameAr: explicitAccessPoint }] }] }] };
  }
  if (accessoryIntent.test(raw) || !Object.hasOwn(typeAliases, family)) return null;
  const relevant = rules.filter(([role]) => typeAliases[family].includes(role));
  return { $nor: relevant.flatMap(([, pat]) => [{ name: pat }, { nameAr: pat }]) };
}
