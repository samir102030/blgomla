/** Interpret only requirements we can verify in public catalogue fields. */
export function extractCatalogueIntent(normalized) {
  let remainder = normalized;
  const filters = {};
  const usages = [];
  const take = (pattern, book) => {
    const match = remainder.match(pattern);
    if (!match) return false;
    remainder = remainder.replace(match[0], " ");
    book?.(match);
    return true;
  };

  // Bigger semantic changes only apply to recognized shopping language. The
  // original exact-name and identifier paths remain intact for short queries.
  const conversational = /^(?:انا\s+)?(?:عايز|عاوز|محتاج|بدور علي|اريد|ممكن|i (?:want|need)|looking for)\s+/u;
  const shopping = take(conversational) || /مناسب|ميزانيه طاقه|خارجيه تعمل|تسجيل.*يشغل|سويتش.*poe/u.test(remainder);
  const budget = /(?:under|up to|max(?:imum)?|اقل من|بحد اقصي|لحد|في حدود|بميزانيه|ميزانيتي)\s+([0-9]{1,8})(?:\s*(?:egp|جنيه))?(?=[\s؟?!،,.]|$)/gu;
  const amounts = [...remainder.matchAll(budget)];
  if (amounts.length === 1) {
    filters.maxPrice = Number(amounts[0][1]);
    remainder = remainder.replace(amounts[0][0], " ");
  }

  if (shopping) {
    remainder = remainder.replace(/[.،؟!?,]+(?=\s|$)/gu, " ");
    if (take(/(?:جهاز\s+تسجيل|record(?:ing)? device|video recorder)(?=[\s،؟]|$)/u)) {
      remainder = "recorder " + remainder;
      take(/(?:يشغل|يدعم|for|supports?|مناسب\s*ل)\s*(\d{1,2})\s*(?:كامير[اهت]+|cameras?)(?=[\s،؟]|$)/u,
        ([, value]) => { filters.channels = Number(value); });
      take(/(?:^|\s)(\d{1,2}(?:\.\d)?)\s*(?:ميجا|megapixels?|mp)(?=[\s،؟]|$)/u,
        ([, value]) => { filters.resolution = Number(value); });
    } else if (/سويتش|\bswitch\b/u.test(remainder)) {
      take(/(?:يشغل|يدعم|for|supports?|مناسب\s*ل)\s*(\d{1,2})\s*(?:كامير[اهت]+|cameras?)(?:\s+ip)?(?=[\s،؟]|$)/u,
        ([, value]) => { filters.minPorts = Number(value); usages.push("ip_camera_network"); });
      if (take(/(?:^|\s)(?:poe|باور اوفر ايثرنت)(?=\s|$)/u)) filters.poe = true;
      take(/(?:يدعم\s+)?(?:ميزانيه طاقه|power budget)\s*(?:لا تقل عن|at least)?\s*(\d{1,4})\s*(?:وات|w)(?=\s|$)/u,
        ([, value]) => { filters.minPowerWatts = Number(value); filters.poe = true; });
    } else if (take(/(?:جهاز\s+بصم[هه]|fingerprint attendance)(?=[\s،؟]|$)/u)) {
      remainder = "attendance " + remainder;
      take(/(?:^|\s)(\d{1,5})\s*(?:موظف(?:ين)?|employees?)(?=[\s،؟]|$)/u,
        ([, value]) => { filters.minUsers = Number(value); });
    } else if (/كابل|كيبل|\bcable\b/u.test(remainder)) {
      if (take(/(?:^|\s)(?:شبكه|network)(?=[\s،؟]|$)/u)) filters.networkCable = true;
      take(/(?:لمسافه|مسافه|at least)?\s*(\d{1,4})\s*(?:متر|meters?|m)(?=[\s،؟]|$)/u,
        ([, value]) => { filters.length = Number(value); });
    } else if (/كامير|\bcameras?\b/u.test(remainder)) {
      if (take(/(?:^|\s)(?:للمحل|لمحل|for (?:my|a) shop)(?=[\s،؟]|$)/u)) usages.push("shop");
      if (take(/(?:تسجل|تسجيل|records?)\s+(?:صوت\s*و\s*صوره|audio and video)(?=[\s،؟]|$)/u)) filters.audio = true;
      if (take(/(?:^|\s)(?:مراقبه\s+)?(?:خارجيه|خارجي|outdoor)(?=\s|$)/u)) filters.outdoor = true;
      if (take(/(?:^|\s)(?:تعمل\s+بالليل|رويه\s+ليليه|night vision)(?=\s|$)/u)) filters.nightVision = true;
      if (take(/(?:^|\s)(?:واي\s*فاي|wifi|wi-fi)(?=[\s،؟]|$)/u)) filters.wifi = true;
    } else if (/لابتوب|\blaptop\b/u.test(remainder)) {
      if (take(/(?:^|\s)(?:مناسب\s+)?(?:للجيمز|للالعاب|gaming)(?=\s|$)/u)) filters.gaming = true;
    }
  }
  return { terms: remainder.replace(/[؟?!،]+/gu, " ").trim(), filters, usages };
}

const searchFields = (regex) => [{ name: regex }, { nameAr: regex }, { features: regex }];
const literal = (value) => String(value).replace(".", "\\.");
const numberLabel = (value, label) => new RegExp(`(?:^|[^0-9.])${literal(value)}\\s*[- ]?\\s*(?:${label})(?=$|[^a-z0-9])`, "i");
const spec = (label, values) => ({
  attributes: { $elemMatch: { name: label, value: { $regex: `^\\s*(?:${values})\\s*(?:[a-z]+|[ء-ي]+)?\\s*$`, $options: "i" } } },
});

export function catalogueIntentClauses(filters, departments = []) {
  const clauses = [];
  const add = (...fields) => clauses.push({ $or: fields });
  if (filters.audio) {
    add(...searchFields(/\bbuilt[- ]in mic(?:rophone)?\b|\bwith audio\b|\baudio recording\b|مايكروفون مدمج|تسجيل صوت/i),
      { attributes: { $elemMatch: { name: /audio|microphone|مايك|صوت/i, value: /^(?:yes|supported|built.in|نعم|مدمج)$/i } } });
    clauses.push({ $nor: searchFields(/\b(?:no audio|without (?:a )?mic(?:rophone)?)\b|بدون صوت/i) });
  }
  if (filters.poe) {
    add(...searchFields(/\bpoe(?:\+{1,2})?(?=$|[^a-z0-9])|802\.3(?:af|at|bt)/i),
      { attributes: { $elemMatch: { name: /poe|power over ethernet/i, value: /^(?:yes|supported|802\.3(?:af|at|bt))$/i } } });
    clauses.push({ $nor: searchFields(/\b(?:no|non[- ]?|without)\s*poe\b|بدون\s*poe/i) });
  }
  if (filters.minPowerWatts > 0) {
    clauses.push({ $expr: { $anyElementTrue: { $map: {
      input: { $ifNull: ["$attributes", []] }, as: "spec",
      in: { $and: [
        { $regexMatch: { input: { $ifNull: ["$$spec.name", ""] }, regex: "^(poe power budget|poe budget|ميزانية طاقة poe)$", options: "i" } },
        { $gte: [{ $convert: { input: { $trim: { input: { $ifNull: ["$$spec.value", ""] }, chars: " Ww" } },
          to: "double", onError: 0, onNull: 0 } }, filters.minPowerWatts] },
      ] },
    } } } });
  }
  if (filters.outdoor) add(...searchFields(/\boutdoor\b|\bip6[5-9]\b|خارجي/i));
  if (filters.nightVision) add(...searchFields(/\b(?:night vision|infrared|smart ir)\b|رؤيه ليليه|رؤية ليلية/i));
  if (filters.gaming) add(...searchFields(/\bgaming\b|جيمنج|للالعاب|للألعاب/i));
  if (filters.wifi) add(...searchFields(/\bwi[- ]?fi\b|واي\s*فاي/i));
  if (filters.networkCable) {
    const cableCategories = departments.filter(row => /network cables?|كابلات شبك[هة]/i.test(`${row.name ?? ""} ${row.nameAr ?? ""}`)).map(row => row._id);
    add(...searchFields(/\b(?:ethernet|cat[ -]?[5-8](?:e|a)?|lan)\b|كابل شبك[هة]/i),
      ...(cableCategories.length ? [{ category: { $in: cableCategories } }] : []));
  }
  if (filters.length > 0) add(...searchFields(numberLabel(filters.length, "m(?:et(?:er|re)s?)?|متر")),
    spec(/length|طول/i, literal(filters.length)));
  if (filters.channels > 0) add(...searchFields(numberLabel(filters.channels, "ch(?:annels?)?|قناه|قناة")),
    spec(/channels?|قنوات/i, literal(filters.channels)));
  if (filters.resolution > 0) add(...searchFields(numberLabel(filters.resolution, "mp|megapixels?|ميجا")),
    spec(/resolution|megapixels?|الدقه|الدقة/i, literal(filters.resolution)));
  if (filters.minPorts > 0) {
    const ports = [4, 5, 6, 8, 9, 10, 12, 16, 18, 20, 24, 26, 28, 32, 48, 52, 64]
      .filter(count => count >= filters.minPorts).join("|");
    if (ports) add(...searchFields(new RegExp(`(?:^|[^0-9])(?:${ports})\\s*[- ]?\\s*(?:ports?|منافذ)(?=$|[^a-z0-9])`, "i")),
      spec(/ports?|منافذ/i, ports));
    else clauses.push({ _id: { $in: [] } });
  }
  if (filters.minUsers > 0) {
    // Unknown capacity never becomes a recommendation. The catalogue stores
    // attributes as text, so only parse simple documented capacity values.
    clauses.push({ $expr: { $anyElementTrue: { $map: {
      input: { $ifNull: ["$attributes", []] }, as: "spec",
      in: { $and: [
        { $regexMatch: { input: { $ifNull: ["$$spec.name", ""] }, regex: "^(user capacity|employees|users|عدد الموظفين|عدد المستخدمين)$", options: "i" } },
        { $gte: [{ $convert: { input: "$$spec.value", to: "int", onError: 0, onNull: 0 } }, filters.minUsers] },
      ] },
    } } } });
  }
  return clauses;
}
