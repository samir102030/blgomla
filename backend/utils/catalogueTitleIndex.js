import { createHash } from "node:crypto";
import { foldShoppingQuery } from "./catalogueUnderstanding.js";

const rawTokens = raw => foldShoppingQuery(raw).match(/\d+(?:[./-]\d+)+[\p{L}]*|[\p{L}\p{N}]+/gu) ?? [];
const key = tokens => createHash("sha256").update(tokens.join("\u001f")).digest("hex").slice(0, 32);
const usable = tokens => tokens.length && tokens.length <= 60;
const wordPattern = /^[\p{L}]{3,32}$/u;
const protectedWords = new Set([
  "ohm", "ohms", "kohm", "mohm", "اوم", "كيلو", "ميجا", "mah", "volt", "volts", "watt", "watts",
  "poe", "nvr", "dvr", "ac", "dc", "wifi", "gigabit", "without", "with", "used", "indoor",
  "outdoor", "adapter", "analogue", "analog", "كهرباء", "خارجي", "داخلي", "بدون", "مستعمل",
]);
const editable = token => wordPattern.test(token) && !protectedWords.has(token);
const prefixKeys = tokens => tokens.flatMap(token => Array.from({ length: Math.min(token.length - 1, 10) },
  (_, index) => token.slice(0, index + 2)));
const holeKeys = (tokens, query = false) => tokens.flatMap((token, i) => (query ? editable(token) : wordPattern.test(token))
  ? [key(tokens.map((word, at) => at === i ? "\u0000" : word))]
  : []);

export function titleIndex(product) {
  const titles = [rawTokens(product.name), rawTokens(product.nameAr)].filter(usable);
  return {
    titleKeys: [...new Set(titles.map(key))],
    typoKeys: [...new Set(titles.filter(tokens => tokens.length >= 2).flatMap(holeKeys))],
    prefixKeys: [...new Set(titles.flatMap(prefixKeys))],
  };
}

function oneEdit(left, right) {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length > right.length) return oneEdit(right, left);
  const i = [...left].findIndex((letter, index) => letter !== right[index]);
  if (i < 0) return right.length === left.length + 1;
  if (left.length < right.length) return left.slice(i) === right.slice(i + 1);
  return left.slice(i + 1) === right.slice(i + 1)
    || (left[i] === right[i + 1] && left[i + 1] === right[i] && left.slice(i + 2) === right.slice(i + 2));
}

export async function findCatalogueTitles(Product, collection, raw, scope, { fuzzy = false } = {}) {
  if (typeof raw !== "string" || raw.length > 320) return [];
  const tokens = rawTokens(raw);
  if (!usable(tokens) || (fuzzy && tokens.length < 2)) return [];
  // Numerical tokens can represent a model or an electrical value. They are
  // never wildcarded, including when trying a spelling correction.
  const keys = fuzzy ? holeKeys(tokens, true) : [key(tokens)];
  if (!keys.length) return [];
  const docs = await Product.db.db.collection(collection).find({
    [fuzzy ? "typoKeys" : "titleKeys"]: { $in: keys },
  }, { projection: { _id: 1 } }).limit(61).toArray();
  if (!docs.length || docs.length > 60) return [];
  const rows = await Product.find({ ...scope, _id: { $in: docs.map(doc => doc._id) } }).select("_id name nameAr").lean();
  const matches = new Map();
  for (const product of rows) for (const rawTitle of [product.name, product.nameAr]) {
    const title = rawTokens(rawTitle);
    if (!fuzzy) {
      if (title.length === tokens.length && title.every((token, i) => token === tokens[i])) {
        matches.set(String(product._id), { id: product._id, key: key(title), text: rawTitle });
      }
      continue;
    }
    if (title.length !== tokens.length) continue;
    const diffs = title.flatMap((token, i) => token !== tokens[i] ? [i] : []);
    if (diffs.length === 1 && editable(tokens[diffs[0]]) && wordPattern.test(title[diffs[0]])
        && oneEdit(tokens[diffs[0]], title[diffs[0]])) {
      matches.set(String(product._id), { id: product._id, key: key(title), text: rawTitle });
    }
  }
  const found = [...matches.values()];
  if (fuzzy && new Set(found.map(row => row.key)).size !== 1) return [];
  return found.map(row => row.id);
}

export async function findTitlePrefixes(Product, collection, raw, scope) {
  const tokens = rawTokens(raw);
  if (!tokens.length || tokens.length > 4 || tokens.some(token => token.length < 2)) return [];
  const keys = tokens.map(token => token.slice(0, 11));
  const references = await Product.db.db.collection(collection)
    .find({ prefixKeys: { $all: keys } }, { projection: { _id: 1 } }).limit(36).toArray();
  const rows = await Product.find({ ...scope, _id: { $in: references.map(ref => ref._id) } }).select("_id name nameAr").lean();
  return rows.filter(product => [product.name, product.nameAr].some(title => {
    const fresh = rawTokens(title);
    return tokens.every(token => fresh.some(word => word.startsWith(token)));
  })).map(product => product._id);
}

// Short model queries may contain one misspelled word and omit the rest of a
// title. Use the numeric model as the anchor and require an unambiguous title
// prefix before leaving the ordinary lexical fallback.
export async function findModelTitlePrefix(Product, collection, raw, scope) {
  if (!/\b[a-z]{1,6}\d{1,5}-\d{3,6}[a-z]{0,3}\s*$/iu.test(raw)) return [];
  const tokens = rawTokens(raw);
  if (tokens.length < 3 || tokens.length > 7) return [];
  const anchors = tokens.filter(token => /\d/.test(token));
  const docs = await Product.db.db.collection(collection)
    .find({ prefixKeys: { $all: anchors } }, { projection: { _id: 1 } }).limit(61).toArray();
  if (!docs.length || docs.length > 60) return [];
  const rows = await Product.find({ ...scope, _id: { $in: docs.map(doc => doc._id) } }).select("_id name nameAr").lean();
  const matches = new Map();
  for (const row of rows) for (const title of [row.name, row.nameAr]) {
    const words = rawTokens(title);
    if (words.length < tokens.length) continue;
    const prefix = words.slice(0, tokens.length);
    const differences = prefix.flatMap((word, index) => word === tokens[index] ? [] : [index]);
    if (differences.length !== 1) continue;
    const [index] = differences;
    if (editable(tokens[index]) && wordPattern.test(prefix[index]) && oneEdit(tokens[index], prefix[index])) {
      matches.set(String(row._id), { id: row._id, prefix: key(prefix) });
    }
  }
  const found = [...matches.values()];
  return new Set(found.map(row => row.prefix)).size === 1 ? found.map(row => row.id) : [];
}
