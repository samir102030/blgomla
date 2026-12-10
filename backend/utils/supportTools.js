import { exactCatalogueIds, exactIdentifier } from "./catalogueIdentity.js";
import { knowledgeEnabled } from "./catalogueKnowledge.js";
/**
 * What the support assistant is allowed to look at.
 *
 * Every answer the assistant gives about this shop comes from one of these
 * functions, and each one decides for itself what the caller may see. That is
 * the point of putting them together: the assistant can be asked anything, so
 * the boundary cannot live in the asking — it has to live here, where a single
 * reading tells you that an order query is never built without a user on it.
 *
 * Nothing here takes an id out of the customer's message and trusts it. An
 * order is found by matching a reference *within* that customer's own orders,
 * so a guessed or copied reference belonging to someone else finds nothing
 * rather than finding someone else's order.
 */
import Order from "../models/order.model.js";
import Product from "../models/product.model.js";
import Category from "../models/category.model.js";
import Brand from "../models/brand.model.js";
import { collectCategoryIds } from "./categoryTree.js";
import { getShippingSettings } from "../models/shippingSettings.model.js";

/**
 * Arabic is typed the way it is spoken, not the way it is spelled. The same
 * word arrives as طلبي / طلبى, إرجاع / ارجاع, شاشة / شاشه — so the shapes that
 * differ only in a hamza, a dotted yaa or a taa marbuta are folded together
 * before anything is matched against them.
 */
/** Where a link the assistant hands out has to point. */
const configuredSiteUrl = (process.env.SITE_URL || "https://www.belgmla.com").replace(/\/+$/, "");
export const SITE_URL = ["https://blgomla.vercel.app", "https://belgmla.com"].includes(configuredSiteUrl)
  ? "https://www.belgmla.com"
  : configuredSiteUrl;

export const normalizeArabic = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/[ً-ْـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    // "٢" is a digit. A customer typing "كاميرا ٢ ميجا حدود ٣ الف" on an
    // Arabic keyboard was invisible to every \d in this codebase — the budget
    // reader, the spec joiner, the search — because Arabic-Indic and Persian
    // numerals are different characters from 0-9.
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/\s+/g, " ")
    .trim();

/**
 * The shop speaks Arabic and its catalogue does not.
 *
 * Six thousand of the products carry no Arabic name at all — they were
 * imported from suppliers' English sheets — so a customer typing لابتوب, which
 * is the ordinary word for the thing, matches nothing in a shop full of
 * laptops. These are the words people actually use at the counter, mapped to
 * the words the rows are written in.
 *
 * Phrases are listed before single words and replaced first: كارت شاشة is a
 * graphics card, and translating its two halves separately would ask for a
 * "card monitor".
 */
const PHRASES = [
  // Brands typed as two Arabic words. A customer asking for "كاميرا هيك فيجن"
  // was searching six thousand English rows for an Arabic word.
  ["هيك فيجن", "hikvision"],
  ["هيكفيجن", "hikvision"],
  ["هايك فيجن", "hikvision"],
  ["هايكفيجن", "hikvision"],
  ["هيك لوك", "hilook"],
  ["ايزي فيز", "ezviz"],
  ["تي بي لينك", "tp-link"],
  ["دي لينك", "d-link"],
  ["اتش بي", "hp"],
  ["يوني فيو", "unv"],
  ["زد كي تيكو", "zkteco"],
  ["ام اس اي", "msi"],
  ["كارت شاشه", "graphics card"],
  ["كارت الشاشه", "graphics card"],
  ["لوحه مفاتيح", "keyboard"],
  ["لوحه ام", "motherboard"],
  ["باور سبلاي", "power supply"],
  ["اكسس بوينت", "access point"],
  ["هارد ديسك", "hard drive"],
  ["لاب توب", "laptop"],
];

const WORDS = {
  لابتوب: "laptop",
  لاب: "laptop",
  شاشه: "monitor",
  شاشات: "monitor",
  هارد: "hard",
  رام: "ram",
  رامات: "ram",
  معالج: "processor",
  بروسيسور: "processor",
  مذربورد: "motherboard",
  طابعه: "printer",
  طابعات: "printer",
  راوتر: "router",
  كاميرا: "camera",
  كاميرات: "camera",
  سماعه: "headset",
  سماعات: "headset",
  كيبورد: "keyboard",
  ماوس: "mouse",
  فلاشه: "flash",
  فلاش: "flash",
  سيرفر: "server",
  تابلت: "tablet",
  موبايل: "phone",
  مروحه: "fan",
  كيسه: "case",
  كيس: "case",
  شاحن: "charger",
  كابل: "cable",
  كابلات: "cable",
  كيبل: "cable",
  كيبلات: "cable",
  سويتش: "switch",
  ماك: "macbook",
  ايفون: "iphone",
  /*
    The makes, spelled the way people type them. The rows all say Hikvision and
    Dahua in Latin letters; the questions arrive saying هيكفيجن وداهوا — and a
    brand the search cannot see is a brand the shop appears not to carry. This
    also teaches `namesAProduct` that a bare brand is a product question:
    "عندكم هيكفيجن؟" deserves a shelf, not "I did not understand".
  */
  هيكفيجن: "hikvision",
  هايكفيجن: "hikvision",
  هيكفيچن: "hikvision",
  هيلوك: "hilook",
  ايزيفيز: "ezviz",
  داهوا: "dahua",
  ايمو: "imou",
  تياندي: "tiandy",
  يونيفيو: "unv",
  ميكروتيك: "mikrotik",
  ميكروتك: "mikrotik",
  سيسكو: "cisco",
  تيندا: "tenda",
  يوبيكويتي: "ubiquiti",
  جراندستريم: "grandstream",
  لينوفو: "lenovo",
  ديل: "dell",
  اسوس: "asus",
  ايسر: "acer",
  توشيبا: "toshiba",
  سامسونج: "samsung",
  سامسونغ: "samsung",
  هواوي: "huawei",
  شاومي: "xiaomi",
  ابل: "apple",
  كانون: "canon",
  ابسون: "epson",
  ايبسون: "epson",
  برذر: "brother",
  براذر: "brother",
  كينجستون: "kingston",
  سانديسك: "sandisk",
  سيجيت: "seagate",
  // Units, which people say in Arabic and every row spells in English.
  // Bare ميجا reads as a camera resolution because in this shop it almost
  // always is one; a number in front of any of these is joined to it below.
  تيرا: "tb",
  جيجا: "gb",
  ميجا: "mp",
  بوصه: "inch",
  انش: "inch",
  وايرلس: "wireless",
  بورت: "port",
  بورتات: "port",
  خارجي: "external",
  داخلي: "internal",
};

/**
 * "الراوتر" is "راوتر" wearing the definite article.
 *
 * Arabic glues the article onto the front of the word and the plural onto the
 * back, and every table in this file is filed under the bare singular. So half
 * the sentences customers actually type — "اللابتوب ده متوفر؟", "عندكم
 * الكاميرات دي" — looked up nothing at all: not translated, so searched in
 * Arabic against six thousand rows whose names are in English.
 *
 * The word as typed is always tried first and only then the stripped forms, and
 * the article only comes off words long enough that losing two letters still
 * leaves a word — so "الفا" stays "الفا".
 */
const bareForms = (word) => {
  const forms = [word];
  const stem = word.length > 4 && word.startsWith("ال") ? word.slice(2) : word;
  if (stem !== word) forms.push(stem);
  for (const suffix of ["ات", "ين", "ون", "هم", "ها"]) {
    if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) {
      forms.push(stem.slice(0, -suffix.length));
    }
  }
  // كاميرات is كاميرا plus a taa, and dropping the whole "ات" leaves كامير.
  if (stem.length >= 5 && stem.endsWith("ت")) forms.push(stem.slice(0, -1));
  return forms;
};

/** The bare form a lookup table would have this word filed under, if any. */
const bare = (word) => bareForms(word).find((form) => WORDS[form]) || bareForms(word)[1] || word;

/** The English the row is written in, kept beside the Arabic that was typed. */
const withEnglish = (term) => {
  let out = normalizeArabic(term);
  for (const [arabic, english] of PHRASES) out = out.split(arabic).join(english);

  /*
    "٢ ميجا" is how a camera's resolution is said out loud and "2MP" is how
    every row spells it. Left as two words, the 2 is too short to survive the
    word filters and "ميجا" matches nothing — so the one specification the
    customer gave never reached the search, and an 8MP camera answered a 2MP
    question. Joined here into the row's own spelling, before the word-by-word
    translation, and the same for storage: "١ تيرا" is "1TB".
  */
  out = out
    .replace(/(\d+)\s*(?:ميجا ?بكسل|ميجابكسل|ميجا|ميغا|mp)/g, "$1mp")
    .replace(/(\d+)\s*(?:جيجابايت|جيجا|جيغا|gb)/g, "$1gb")
    .replace(/(\d+)\s*(?:تيرابايت|تيرا|tb)/g, "$1tb");

  return out
    .split(/\s+/)
    .map((word) => WORDS[word] || WORDS[bare(word)] || word)
    .join(" ")
    .trim();
};

/**
 * Does this sentence name something the shop sells?
 *
 * The intent list reads a question by the words that frame it — "بكام",
 * "عندكم", "عايز". A customer who types "لابتوب للشغل حدود 25 الف" frames
 * nothing; they just say what they want, and the sentence fell through to
 * "I did not understand" while the catalogue held forty answers to it.
 *
 * So the goods themselves are also a signal. This is the same vocabulary the
 * search already translates with, which keeps the two in step: a word that can
 * find a product is a word that can start a product question.
 */
const PRODUCT_NOUNS = new Set([
  ...Object.keys(WORDS).map((w) => normalizeArabic(w)),
  ...PHRASES.map(([arabic]) => normalizeArabic(arabic)),
  ...Object.values(WORDS),
  // English as customers type it, which is rarely the noun in the row.
  "laptop", "notebook", "pc", "monitor", "screen", "router", "switch", "camera",
  "cctv", "dvr", "nvr", "printer", "scanner", "headset", "speaker", "keyboard",
  "mouse", "ssd", "hdd", "ram", "cpu", "gpu", "ups", "server", "tablet",
  "iphone", "macbook", "playstation", "ps5", "xbox",
]);

export const namesAProduct = (text) => {
  const folded = normalizeArabic(text);
  if (PHRASES.some(([arabic]) => folded.includes(normalizeArabic(arabic)))) return true;
  return folded
    .split(/[\s,،.؟?!]+/)
    .some(
      (word) =>
        word.length >= 2 && bareForms(word).some((form) => PRODUCT_NOUNS.has(form))
    );
};

/**
 * The shelf a word names — "لابتوب" is the Laptops category, not a word to
 * look for inside product names.
 *
 * Searching the name alone is how "كل اللابات تحت 25 ألف" answered with a
 * keyboard sticker and a patch cord: both are called "… For Laptop …", both
 * cost less than 25,000, and by the only test the search applied they were
 * laptops. Filed under the right shelf, the same question returns 128 machines
 * and nothing else.
 *
 * Deliberately conservative. A category is used only when its whole name *is*
 * the word — "Laptops", "Routers", "Monitors" — because a near match narrows
 * the answer instead of sharpening it: "كاميرا" resolving to "IP Cameras"
 * would quietly hide every analogue camera in the shop. Anything that does not
 * match exactly falls through to the search that was there before.
 */
const VOCAB_TTL_MS = 10 * 60 * 1000;
let vocab = null;
let vocabAt = 0;

/** Plural to singular, in both languages, as far as a shop needs it. */
const singular = (word) => {
  if (/[a-z0-9]$/.test(word)) {
    if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
    if (word.endsWith("es") && word.length > 4) return word.slice(0, -2);
    if (word.endsWith("s") && word.length > 3) return word.slice(0, -1);
    return word;
  }
  return bareForms(word).slice(-1)[0];
};

/**
 * A word reduced to the consonants it is built on, in either alphabet.
 *
 * Four hundred and forty-four brands are filed in Latin letters and not one of
 * them carries an Arabic name, while the questions arrive written the way the
 * make is *said*: هيكفيجن، ابسون، سيجيت. No table could be written by hand for
 * all of them and stay true as the catalogue grows, so both sides are reduced
 * to the same skeleton instead — Arabic marks vowels weakly and Egyptian
 * Arabic has no p and no v, so those collapse too — and "هيكفيجن" and
 * "Hikvision" both come out as roughly "hkfsn".
 */
const AR_CONSONANT = {
  ب: "b", پ: "b", ت: "t", ث: "t", ج: "g", چ: "g", ح: "h", خ: "k", د: "d",
  ذ: "z", ر: "r", ز: "z", س: "s", ش: "s", ص: "s", ض: "d", ط: "t", ظ: "z",
  غ: "g", ف: "f", ڤ: "f", ق: "k", ك: "k", ل: "l", م: "m", ن: "n", ه: "h",
};

const squeeze = (text) => text.replace(/(.)\1+/g, "$1");

const skeletonOf = (word) => {
  const folded = normalizeArabic(word);
  if (/[\u0600-\u06FF]/.test(folded)) {
    return squeeze([...folded].map((letter) => AR_CONSONANT[letter] || "").join(""));
  }
  return squeeze(
    folded
      .replace(/[^a-z]/g, "")
      .replace(/ph/g, "f")
      .replace(/ck/g, "k")
      .replace(/sh/g, "s")
      .replace(/ch/g, "s")
      .replace(/th/g, "t")
      .replace(/x/g, "ks")
      .replace(/[aeiouwy]/g, "")
      .replace(/v/g, "f")
      .replace(/p/g, "b")
      .replace(/[cq]/g, "k")
      .replace(/j/g, "g")
  );
};

/** Levenshtein, bounded by the two words we are ever comparing. */
const editDistance = (a, b) => {
  const rows = a.length;
  const cols = b.length;
  let previous = Array.from({ length: cols + 1 }, (_, i) => i);
  for (let i = 1; i <= rows; i += 1) {
    const current = [i];
    for (let j = 1; j <= cols; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    previous = current;
  }
  return previous[cols];
};

/** The one word a category is called, or nothing if it is called several. */
const soleWord = (label) => {
  const parts = normalizeArabic(label).split(/[^0-9a-z؀-ۿ]+/).filter(Boolean);
  return parts.length === 1 ? singular(parts[0]) : null;
};

/**
 * Everything the shop calls its own things, read from the shop.
 *
 * Every category carries an Arabic name — all three hundred and forty-nine of
 * them — so the Arabic side of the catalogue needs no invention at all: it is
 * already written down, and this reads it. Brands are the opposite and are
 * matched by sound; see `skeletonOf`.
 */
const loadVocab = async () => {
  if (vocab && Date.now() - vocabAt < VOCAB_TTL_MS) return vocab;

  const [categories, brands] = await Promise.all([
    Category.find({ deleted: { $ne: true } }).select("_id name nameAr level").lean(),
    Brand.find({ deleted: { $ne: true } }).select("_id name nameAr").lean(),
  ]);

  // Whole names first — "كاميرات ip", "لابتوبات جيمنج", "طابعات ليزر" are how
  // the shelves are actually labelled, and a customer quoting one means it.
  const byPhrase = new Map();
  const byWord = new Map();

  const keepShallowest = (map, key, row) => {
    if (!key) return;
    const held = map.get(key);
    if (!held || (row.level ?? 9) < (held.level ?? 9)) map.set(key, row);
  };

  for (const row of categories) {
    for (const label of [row.name, row.nameAr]) {
      const phrase = normalizeArabic(label);
      if (phrase.length >= 3) keepShallowest(byPhrase, phrase, row);
      keepShallowest(byWord, soleWord(label), row);
    }
  }

  const brandByName = new Map();
  const brandBySkeleton = new Map();
  for (const row of brands) {
    const name = normalizeArabic(row.name);
    if (name.length >= 2) brandByName.set(name, row);
    if (row.nameAr) brandByName.set(normalizeArabic(row.nameAr), row);

    const key = skeletonOf(row.name);
    if (key.length >= 3) {
      const held = brandBySkeleton.get(key) || [];
      held.push(row);
      brandBySkeleton.set(key, held);
    }
  }

  vocab = { byPhrase, byWord, brandByName, brandBySkeleton };
  vocabAt = Date.now();
  return vocab;
};

/**
 * The make the sentence names.
 *
 * Spelling first, sound second, and nothing at all when the sound is ambiguous.
 * A wrong brand is worse than no brand: filtering a camera question down to the
 * wrong manufacturer answers confidently with products the customer did not ask
 * about, while declining to filter just leaves the word in the search. So a
 * sound-alike is only accepted when it is the single best match, close, and
 * long enough that being close means something — "سيسكو" reduces to "sk", which
 * half the catalogue's brands are within one letter of, and is let go.
 */
/*
  Words that are the trade, not a make.

  "nvr" reduces to n-v-r and Nvidia reduces to n-v-d: one letter apart, so a
  customer asking about the difference between eight-channel NVRs was handed a
  GeForce graphics card. The sound matcher is right to be generous with four
  hundred makes it has never been taught to spell — but the shop's own jargon
  is the one place where a near-miss is never a make, and it is exactly the
  vocabulary customers type most.
*/
const TRADE_WORDS = new Set([
  "nvr", "dvr", "xvr", "hvr", "cctv", "poe", "ptz", "ip", "ir", "wdr", "onvif",
  "nas", "san", "hdd", "ssd", "nvme", "sata", "ram", "rom", "cpu", "gpu", "psu",
  "ups", "kvm", "pbx", "voip", "lan", "wan", "wifi", "vpn", "dns", "poe+",
  "usb", "hdmi", "vga", "sdi", "bnc", "rj45", "cat5", "cat6", "cat7",
  "mp", "gb", "tb", "mb", "hd", "uhd", "sd", "fhd", "4k", "8k",
]);

export const brandFor = async (text, { exactOnly = false } = {}) => {
  const { brandByName, brandBySkeleton } = await loadVocab();
  const words = normalizeArabic(text).split(/[\s,،.؟?!]+/).filter(Boolean);

  /*
    Translated first, which is what makes the two layers one.

    `withEnglish` already knows the makes whose Arabic spelling is too short or
    too common for sound to settle — داهوا، سيسكو، ابل، اسوس all reduce to two
    consonants that half this catalogue is within a letter of. Running the
    sentence through it turns those into the catalogue's own spelling and the
    exact pass below catches them; everything it has never heard of falls to the
    skeleton pass, which is the half that scales to four hundred brands.
  */
  const spelled = withEnglish(text).split(/[\s,،.؟?!]+/).filter(Boolean);

  for (const word of [...spelled, ...words]) {
    if (word.length < 2) continue;
    const exact = brandByName.get(word);
    if (exact) return { id: String(exact._id), name: exact.name };
  }
  // Two words that are one name — "tp link", "hik vision".
  for (const list of [spelled, words]) {
    for (let i = 0; i < list.length - 1; i += 1) {
      const joined = brandByName.get(`${list[i]}${list[i + 1]}`);
      if (joined) return { id: String(joined._id), name: joined.name };
    }
  }

  if (exactOnly) return null;

  for (const word of words) {
    if (TRADE_WORDS.has(word)) continue;

    const key = skeletonOf(word);
    if (key.length < 3) continue;

    let best = null;
    let bestDistance = Infinity;
    let tied = false;
    for (const [candidate, rows] of brandBySkeleton) {
      if (Math.abs(candidate.length - key.length) > 1) continue;
      const gap = editDistance(key, candidate);
      if (gap < bestDistance) {
        bestDistance = gap;
        best = rows[0];
        tied = rows.length > 1;
      } else if (gap === bestDistance) {
        tied = true;
      }
    }
    /*
      An exact skeleton can be short; a guess cannot.

      At three consonants a single edit is a third of the word wrong, which is
      not a resemblance — it is two different words. So a distance of one has
      to earn a longer skeleton, and three-letter words match only exactly.
    */
    const needed = bestDistance === 0 ? 3 : 4;
    if (best && bestDistance <= 1 && !tied && key.length >= needed) {
      return { id: String(best._id), name: best.name };
    }
  }
  return null;
};

/**
 * The shelf the sentence names.
 *
 * The whole label is tried before any single word of it, because "كاميرات ip"
 * is a shelf and "كاميرا" on its own is not — there is no single Cameras
 * category, and resolving it to the first camera shelf that matched would hide
 * every analogue camera in the shop. A single word is accepted only when it is
 * the category's entire name.
 */
export const categoryFor = async (text) => {
  const { byPhrase, byWord } = await loadVocab();
  const folded = normalizeArabic(text);

  let longest = null;
  for (const [phrase, row] of byPhrase) {
    if (phrase.length < 4 || !folded.includes(phrase)) continue;
    if (!longest || phrase.length > longest.phrase.length) longest = { phrase, row };
  }
  if (longest) {
    return {
      id: String(longest.row._id),
      name: longest.row.name,
      nameAr: longest.row.nameAr || "",
      ids: await collectCategoryIds(longest.row._id),
    };
  }

  for (const raw of folded.split(/[\s,،.؟?!]+/)) {
    if (raw.length < 3) continue;
    const tries = new Set();
    for (const form of bareForms(raw)) {
      tries.add(singular(form));
      if (WORDS[form]) tries.add(singular(WORDS[form]));
    }
    for (const form of tries) {
      const hit = byWord.get(form);
      if (hit) {
        return {
          id: String(hit._id),
          name: hit.name,
          nameAr: hit.nameAr || "",
          ids: await collectCategoryIds(hit._id),
        };
      }
    }
  }
  return null;
};

/**
 * Is the make the only thing this sentence names?
 *
 * Deciding that in the brain would mean counting Arabic words, and the count
 * lies in both directions: "تي بي لينك" is three words and one make, while
 * "هيكفيجين" is one word the translation table has never seen. Decided here
 * instead, where the sentence can be put through the same spelling and the same
 * sound the make was recognised by.
 */
export const namesOnlyABrand = (text, brand) => {
  if (!brand?.id) return false;

  const key = skeletonOf(brand.name);
  const spelled = normalizeArabic(brand.name);

  const rest = withEnglish(text)
    .split(/[\s,،.؟?!]+/)
    .filter(Boolean)
    .filter((word) => {
      if (word.length < 2) return false;
      // The make written the way the catalogue writes it: "tp-link", "hikvision".
      if (spelled.includes(word) || word.includes(spelled)) return false;
      // …or the way it is said: "هيكفيجين" against "Hikvision".
      const sound = skeletonOf(word);
      return !(sound.length >= 3 && editDistance(sound, key) <= 1);
    });

  return rest.length === 0;
};

/**
 * Which shelves a make actually fills.
 *
 * "هل يوجد هيكفيجين" is a real question with no good answer: the shop carries
 * four hundred Hikvision products across cameras, recorders and displays, and
 * four of them picked at random — an 86-inch whiteboard at 95,000 opened the
 * list — tell the customer nothing except that we did not understand what he
 * meant. What he needs back is the shape of the range, so he can say which part
 * of it he wants.
 *
 * Counted through `find` rather than an aggregation on purpose: the model hides
 * the unpublished Electronics branch on `find`, and an aggregation would walk
 * straight past that switch and name a shelf the storefront does not show.
 */
export const brandShelves = async (brand, { limit = 5 } = {}) => {
  if (!brand?.id) return [];

  const rows = await Product.find({
    brand: brand.id,
    isActive: { $ne: false },
    deleted: { $ne: true },
    approvalStatus: "approved",
  })
    .select("category")
    .limit(400)
    .lean();

  const tally = new Map();
  for (const row of rows) {
    const key = String(row.category || "");
    if (key) tally.set(key, (tally.get(key) || 0) + 1);
  }

  const top = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit);
  if (!top.length) return [];

  const found = await Category.find({ _id: { $in: top.map(([id]) => id) } })
    .select("name nameAr")
    .lean();
  const byId = new Map(found.map((c) => [String(c._id), c]));

  return top
    .map(([id]) => byId.get(id))
    .filter(Boolean)
    .map((c) => ({ id: String(c._id), name: c.name, nameAr: c.nameAr || "" }));
};

/**
 * The governorate in "الشحن للاسكندرية بكام".
 *
 * `shippingFacts` has taken one since it was written and nothing ever passed
 * it, so the answer was the national one however specific the question. Matched
 * against the shop's own configured zones first — those are the names the fees
 * are filed under — and against a spelling list only as a fallback, so a zone
 * named in a way this list never anticipated still resolves.
 */
const GOVERNORATES = [
  "القاهره", "الجيزه", "الاسكندريه", "اسكندريه", "القليوبيه", "الشرقيه",
  "الدقهليه", "المنصوره", "البحيره", "دمنهور", "الغربيه", "طنطا", "المنوفيه",
  "كفر الشيخ", "دمياط", "بورسعيد", "الاسماعيليه", "السويس", "شمال سيناء",
  "جنوب سيناء", "بني سويف", "الفيوم", "المنيا", "اسيوط", "سوهاج", "قنا",
  "الاقصر", "اسوان", "البحر الاحمر", "الغردقه", "الوادي الجديد", "مطروح",
  "العلمين", "الساحل الشمالي", "6 اكتوبر", "الشيخ زايد", "العاشر من رمضان",
];

export const governorateIn = async (text) => {
  const folded = normalizeArabic(text);
  const { zones = [] } = await shippingFacts();
  const configured = zones
    .map((z) => z.governorate)
    .find((name) => name && folded.includes(normalizeArabic(name)));
  if (configured) return configured;
  return GOVERNORATES.find((name) => folded.includes(normalizeArabic(name))) || null;
};

/** What the customer sees on their orders page, and so what they will quote. */
export const orderReference = (id) => String(id).slice(-8).toUpperCase();

/** Pull anything that looks like an order reference out of a sentence. */
export const referenceIn = (text) => {
  const match = String(text || "")
    .toUpperCase()
    .match(/[0-9A-F]{8,24}/g);
  return match ? match[0] : null;
};

const money = (n) => Math.round(Number(n || 0));

const orderSummary = (order) => ({
  reference: orderReference(order._id),
  id: String(order._id),
  status: order.status,
  placedAt: order.createdAt,
  total: money(order.totalPrice),
  delivered: !!order.isDelivered,
  deliveredAt: order.deliveredAt || null,
  tracking: order.trackingNumber || null,
  items: (order.orderItems || []).map((item) => ({
    name: item.product?.name || item.collectionName || "",
    nameAr: item.product?.nameAr || "",
    quantity: item.quantity,
    price: money(item.price),
  })),
});

/** The caller's own recent orders. Never anyone else's — see the file note. */
export const recentOrders = async (user, { limit = 5 } = {}) => {
  if (!user) return [];
  const orders = await Order.find({ user: user._id })
    .sort({ createdAt: -1 })
    .limit(Math.min(limit, 10))
    .populate("orderItems.product", "name nameAr")
    .lean();
  return orders.map(orderSummary);
};

/**
 * One of the caller's orders by the reference they quoted.
 *
 * The reference is the tail of the id, so it is matched against the caller's
 * own orders rather than looked up directly: a customer reading out someone
 * else's reference gets "not found", which is the honest answer to "where is
 * *my* order" when it isn't theirs.
 */
export const findOrder = async (user, reference) => {
  if (!user || !reference) return null;
  const wanted = String(reference).toUpperCase().replace(/^#/, "");
  const orders = await Order.find({ user: user._id })
    .sort({ createdAt: -1 })
    .limit(50)
    .populate("orderItems.product", "name nameAr")
    .lean();
  const hit = orders.find(
    (o) =>
      orderReference(o._id) === wanted ||
      String(o._id).toUpperCase().endsWith(wanted)
  );
  return hit ? orderSummary(hit) : null;
};

/**
 * Catalogue search, seen exactly as a shopper sees it.
 *
 * No filter is lifted here on purpose. The Product model hides the Electronics
 * shelf from plain finds, and an assistant that quietly saw more than the
 * storefront does would answer questions about things the customer cannot
 * reach from any page.
 */
export const networkCableGrade = (text) =>
  /(?:\bcat(?:egory)?|(?:^|[^\p{L}\p{N}])كات)[\s-]*([5-8](?:[ae])?)\b/iu.exec(normalizeArabic(text))?.[1] || null;

const PRODUCT_TYPE_PATTERNS = [
  /\b(?:cables?|cords?)\b|ك[او]بل|كيبل|اسلاك|سلك/iu,
  /\b(?:cameras?|كاميرا)\b|كامير/iu,
  /\bnvr\b/i,
  /\bdvr\b/i,
  /\b(?:routers?|راوتر)\b|راوتر/iu,
  /\b(?:network\s+switch(?:es)?|switch(?:es)?)\b|سويتش/iu,
  /\b(?:monitors?|displays?)\b|شاش[هة]/iu,
  /\b(?:laptops?|notebooks?)\b|لابتوب/iu,
  /\b(?:printers?)\b|طابع[هة]/iu,
  /\b(?:keyboards?)\b|كيبورد|لوح[هة] مفاتيح/iu,
  /\b(?:headsets?|headphones?)\b|هيدسيت/iu,
  /\b(?:graphics? cards?|gpu)\b|كارت شاش[هة]/iu,
];
const CABLE_INTERFACE = /\b(?:hdmi|displayport|usb(?:[-\s]?[abc])?|rj[-\s]?45|vga|dvi|sdi|bnc|ethernet)\b/i;

export const searchProducts = async (
  query,
  {
    limit = 5,
    strict = false,
    maxPrice = 0,
    sort = null,
    category = null,
    brand = null,
    withTotal = false,
  } = {}
) => {
  // Two readings of the same question. Rows imported from suppliers are named
  // in English and rows entered by hand are named in Arabic, so the words the
  // customer typed are tried as they were typed and again translated, and
  // whichever half of the catalogue holds the answer is reached.
  const arabic = normalizeArabic(query);
  const english = withEnglish(query);
  const term = english;
  // Nothing to search for. Shaped like every other answer, because a caller
  // that asked for a total and got a bare array back crashes on the first
  // property it reads.
  if (term.length < 2) return withTotal ? { items: [], total: 0 } : [];

  const rx = (word) => new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const anyField = (word) => ({ $or: [{ name: rx(word) }, { nameAr: rx(word) }, { sku: rx(word) }] });

  /**
   * People type "msi monitor", and no product is called that — it is an "MSI
   * MAG 276CF … Gaming Monitor". Matching the sentence as one string finds
   * nothing, so each word has to be found somewhere in the row and the row
   * kept only if all of them are.
   *
   * Stripped to the bare word for these passes only, and safely so: they match
   * a substring, and "راوتر" finds both "راوتر" and "الراوتر" while "الراوتر"
   * finds only one of them. The text index above still sees the sentence as it
   * was typed.
   */
  const wordsOf = (text) =>
    text.split(/\s+/).filter((w) => w.length >= 2).slice(0, 6).map(bare);
  const words = wordsOf(english);
  const arabicWords = arabic === english ? [] : wordsOf(arabic);
  const productTypes = PRODUCT_TYPE_PATTERNS.filter((pattern) => pattern.test(english));
  const productType = productTypes.length === 1 ? productTypes[0] : null;
  const cableInterface = PRODUCT_TYPE_PATTERNS[0].test(english)
    ? CABLE_INTERFACE.exec(english)?.[0]
    : null;
  const constraints = [];
  const requiredType = cableInterface ? PRODUCT_TYPE_PATTERNS[0] : productType;
  if (requiredType) constraints.push({ $or: [{ name: requiredType }, { nameAr: requiredType }] });
  if (cableInterface) {
    const connector = cableInterface.replace(/[-\s]/g, "");
    const interfacePattern = new RegExp("\\b" + connector.split("").join("[-\\s]?") + "\\b", "i");
    constraints.push({ $or: [{ name: interfacePattern }, { nameAr: interfacePattern }, { sku: interfacePattern }] });
  }
  const withConstraints = (conditions) => constraints.length
    ? { ...conditions, $and: [...(conditions.$and || []), ...constraints] }
    : conditions;

  /*
    A ceiling belongs in the query rather than in a filter over the answer.

    The index ranks rows by how well the words matched, which says nothing about
    price, so filtering afterwards threw away the whole shortlist whenever the
    best-matching rows happened to be the expensive ones — and the shop told a
    customer with 25,000 to spend that it had nothing for him. The widest
    discount the shop allows is 13%, so the cut is made a little above the
    ceiling and the exact figure is checked by the caller against the sale price.

    `$gt: 0` matters as much as the ceiling. Sixty-seven of the rows under
    25,000 are under it because they carry no price at all — a price of zero is
    the shop not having set one, not the thing being free — and sorted cheapest
    first they filled the whole answer with laptops offered at nothing.
  */
  const ceiling =
    maxPrice > 0 ? { price: { $gt: 0, $lte: Math.round(maxPrice / 0.87) } } : {};

  // The shelf, when the sentence named one. Products hang off the leaves, so
  // it is the whole subtree or nothing.
  const shelf = category?.ids?.length ? { category: { $in: category.ids } } : {};

  /*
    The make, when the sentence named one. Filed as a reference on the row, so
    asking for Hikvision this way is exact — where leaving "hikvision" in the
    text search would also return every row that merely mentions it.
  */
  const make = brand?.id ? { brand: brand.id } : {};

  const base = {
    isActive: { $ne: false },
    deleted: { $ne: true },
    /*
      The same gate the storefront uses. A vendor's product waiting on approval
      is not on any page a customer can reach, and the assistant was quoting it
      a price for it — the one thing this file's whole design is meant to
      prevent. `approvalStatus` defaults to "pending", so this is the difference
      between the catalogue and the queue behind it.
    */
    approvalStatus: "approved",
    ...ceiling,
    ...shelf,
    ...make,
  };

  // Which conditions produced the rows, so a total can be counted for exactly
  // the same question rather than for a wider one.
  let matched = null;

  const run = async (conditions, { byScore = false } = {}) => {
    const query = Product.find({ ...base, ...withConstraints(conditions) })
      .select(
        "name nameAr slug price salePercentage saleActive saleStartsAt saleEndsAt stock images brand"
      )
      .populate("brand", "name")
      .limit(Math.min(limit, 24));

    if (sort === "price_asc") {
      // Asked for a list under a budget, the useful order is cheapest first —
      // not how well the words matched, which the customer cannot see.
      query.sort({ price: 1 });
    } else if (byScore) {
      // A text search matches any of the words, so "msi monitor" pulls every
      // monitor in the shop. Ranking puts the rows that matched both first —
      // without it the answer is confidently about the wrong brand.
      query.select({ score: { $meta: "textScore" } }).sort({ score: { $meta: "textScore" } });
    }

    const rows = await query.lean();
    if (rows.length && !matched) matched = conditions;
    return rows;
  };

  /** How many rows the question has in total, not just how many were shown. */
  const totalFor = async (rows) => {
    if (!withTotal) return undefined;
    if (!rows.length) return 0;
    return Product.countDocuments({ ...base, ...withConstraints(matched || {}) });
  };

  /*
    A percentage is not a sale.

    Rows carry a `salePercentage` whose flag is off: 82% sitting on a camera
    whose sale was never switched on. The shop's own page reads the flag and
    prints 959; this file did not, and quoted 173 — an 82% discount that does
    not exist, to a customer on Messenger, in writing. Eight hundred and
    seventy-six rows carry a percentage above the 13% the shop actually allows,
    so this was not one unlucky camera.

    A sale counts when the flag is on, the percentage is real, and today is
    inside whatever window was set. Anything else is list price, which is what
    the customer will be charged.
  */
  const onSale = (p) => {
    if (!p.saleActive) return false;
    if (!(Number(p.salePercentage) > 0)) return false;

    const now = Date.now();
    const from = p.saleStartsAt ? new Date(p.saleStartsAt).getTime() : null;
    const until = p.saleEndsAt ? new Date(p.saleEndsAt).getTime() : null;
    if (from && Number.isFinite(from) && from > now) return false;
    if (until && Number.isFinite(until) && until < now) return false;

    return true;
  };

  /**
   * `url` is built here rather than left to the caller.
   *
   * The assistant is asked for a link a dozen times a day and the product
   * page is keyed by id, not slug — so a model asked to compose the link
   * from a slug produces a plausible URL that 404s. Handing it the finished
   * link is the difference between a customer tapping through and a customer
   * deciding the shop is broken.
   */
  const shape = (rows) =>
    rows.map((p) => ({
      id: String(p._id),
      name: p.name,
      nameAr: p.nameAr || "",
      slug: p.slug,
      url: `${SITE_URL}/product/${p._id}`,
      brand: p.brand?.name || "",
      price: money(p.price),
      salePrice: onSale(p) ? money(p.price * (1 - p.salePercentage / 100)) : null,
      // Whether, not how many — the count is the shop's number, and nothing
      // outside this file has any business repeating it to a customer.
      inStock: Number(p.stock || 0) > 0,
      image: p.images?.[0]?.url || p.images?.[0] || null,
    }));

  /**
   * `strict` is for the caller that is *guessing* the sentence was a product
   * name rather than having been told so. A text search matches any one of the
   * words, which means "I want to talk to someone" comes back holding a
   * security camera — confident, irrelevant, and worse than no answer. Under
   * strict every word has to appear in the row, so a guess that is wrong finds
   * nothing and the assistant admits it did not understand, which is true.
   */
  const answer = async (rows) =>
    withTotal ? { items: shape(rows), total: await totalFor(rows) } : shape(rows);

  const identifier = knowledgeEnabled() ? exactIdentifier(query) : null;
  if (identifier) {
    const ids = await exactCatalogueIds(Product, identifier, base);
    if (ids.length || identifier.type) return answer(await run({ _id: { $in: ids } }));
  }

  const cableGrade = networkCableGrade(term);
  if (cableGrade) {
    // Keep an explicit cable grade in every match, including loose searches.
    const gradePattern = new RegExp("(?:\\bcat(?:egory)?|(?:^|[^\\p{L}\\p{N}])كات)[\\s-]*" + cableGrade + "\\b", "iu");
    const gradeFields = { $or: [{ name: gradePattern }, { nameAr: gradePattern }, { sku: gradePattern }] };
    if (/\b(?:cables?|cords?)\b/i.test(term)) {
      const cablePattern = /\b(?:cables?|cords?)\b|ك[او]بل|كابلات|اسلاك/iu;
      return answer(await run({ $and: [gradeFields, { $or: [{ name: cablePattern }, { nameAr: cablePattern }] }] }));
    }
    return answer(await run(gradeFields));
  }

  if (cableInterface) return answer(await run({}));

  if (strict) {
    let rows = words.length ? await run({ $and: words.map(anyField) }) : [];
    if (!rows.length && arabicWords.length) {
      rows = await run({ $and: arabicWords.map(anyField) });
    }
    /*
      A make or a shelf is not a guess.

      `strict` exists so that a sentence which merely *might* be a product name
      does not come back holding a security camera — every word has to appear in
      the row, and a wrong guess finds nothing. But a brand read out of the
      sentence is not a guess at all: it is a name this shop files four hundred
      of its own products under. "هل يوجد هيكفيجين" was answering "I did not
      understand" while the row filter sat one line below, unreached, holding
      every Hikvision camera in the catalogue — because the strict branch
      returned before the fallback the loose branch already had.
    */
    if (!rows.length && (category?.ids?.length || brand?.id)) rows = await run({});
    return answer(rows);
  }

  /*
    "كل اللابات تحت 25 ألف" names a shelf and nothing else, and there the shelf
    *is* the question: requiring the word as well would drop the machines whose
    row happens to be called a Notebook. But "لابتوب lenovo حدود 25 الف" names a
    shelf *and* a make, and answering that with the twelve cheapest laptops in
    the shop would be ignoring half of what was asked — so the shelf only stands
    in for the search when it is all the customer gave.
  */
  const shelfIsTheQuestion =
    (category?.ids?.length || brand?.id) && sort === "price_asc" && words.length <= 1;

  if (shelfIsTheQuestion) {
    const shelfRows = await run({});
    if (shelfRows.length) return answer(shelfRows);
  }

  /**
   * The catalogue runs to five figures, and a regular expression over it is a
   * collection scan every time somebody asks a question. The text index on the
   * product name answers the common case — Latin names, several words, in any
   * order — in one indexed lookup, so it is tried first and the scan is kept
   * for what the index cannot see: Arabic names and SKUs.
   */
  let products = await run({ $text: { $search: term } }, { byScore: true });

  if (!products.length && words.length) {
    products = await run({ $and: words.map(anyField) });
  }
  if (!products.length && arabicWords.length) {
    products = await run({ $and: arabicWords.map(anyField) });
  }

  // One wrong word should not lose the whole search; the longest is the most
  // specific thing they typed.
  if (!products.length && words.length > 1) {
    const longest = words.slice().sort((a, b) => b.length - a.length)[0];
    products = await run(anyField(longest));
  }
  if (!products.length && !words.length) products = await run(anyField(term));

  /*
    Last resort with a shelf in hand: the words found nothing, but the customer
    did tell us which aisle to look down. Better the right aisle than "we do not
    stock that".
  */
  if (!products.length && (category?.ids?.length || brand?.id)) products = await run({});

  return answer(products);
};

/**
 * Shipping, answered from the shop's own settings rather than from a sentence
 * somebody typed into a policy page a year ago. The zone table is the same one
 * checkout charges from, so the number the assistant quotes is the number the
 * customer will pay.
 */
export const shippingFacts = async (governorate) => {
  const s = await getShippingSettings();
  const zone =
    governorate &&
    (s.zones || []).find((z) =>
      String(z.governorate).toLowerCase().includes(String(governorate).toLowerCase())
    );

  return {
    enabled: s.enabled !== false,
    fee: money(zone ? zone.fee : s.defaultFee),
    zone: zone ? zone.governorate : null,
    freeOver: money(s.freeShippingThreshold),
    daysMin: zone?.deliveryDaysMin || s.deliveryDaysMin,
    daysMax: zone?.deliveryDaysMax || s.deliveryDaysMax,
    zones: (s.zones || []).map((z) => ({ governorate: z.governorate, fee: money(z.fee) })),
  };
};

export default {
  namesAProduct,
  governorateIn,
  categoryFor,
  brandFor,
  brandShelves,
  namesOnlyABrand,
  orderReference,
  referenceIn,
  recentOrders,
  findOrder,
  searchProducts,
  shippingFacts,
};
