import { createHash } from "node:crypto";
import { foldShoppingQuery } from "./catalogueUnderstanding.js";

const rawTokens = raw => foldShoppingQuery(raw).match(/[\p{L}\p{N}]+/gu) ?? [];
const key = tokens => createHash("sha256").update(tokens.join("\u001f")).digest("hex").slice(0, 32);
const usable = tokens => tokens.length && tokens.length <= 32;
const wordPattern = /^[\p{L}]{4,32}$/u;
const holeKeys = tokens => tokens.flatMap((token, i) => wordPattern.test(token)
  ? [key(tokens.map((word, at) => at === i ? "\u0000" : word))]
  : []);

export function titleIndex(product) {
  const titles = [rawTokens(product.name), rawTokens(product.nameAr)].filter(usable);
  return {
    titleKeys: [...new Set(titles.map(key))],
    typoKeys: [...new Set(titles.filter(tokens => tokens.length >= 3 && tokens.length <= 20).flatMap(holeKeys))],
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
  if (typeof raw !== "string" || raw.length > 220) return [];
  const tokens = rawTokens(raw);
  if (!usable(tokens) || tokens.length < 2 || (fuzzy && tokens.length < 3)) return [];
  // Numerical tokens can represent a model or an electrical value. They are
  // never wildcarded, including when trying a spelling correction.
  const keys = fuzzy ? holeKeys(tokens) : [key(tokens)];
  if (!keys.length) return [];
  const docs = await Product.db.db.collection(collection).find({
    [fuzzy ? "typoKeys" : "titleKeys"]: { $in: keys },
  }, { projection: { _id: 1 } }).limit(61).toArray();
  if (!docs.length || docs.length > 60) return [];
  const rows = await Product.find({ ...scope, _id: { $in: docs.map(doc => doc._id) } }).select("_id name nameAr").lean();
  return rows.filter(product => [product.name, product.nameAr].some(rawTitle => {
    const title = rawTokens(rawTitle);
    if (!fuzzy) return title.length === tokens.length && title.every((token, i) => token === tokens[i]);
    if (title.length !== tokens.length) return false;
    const diffs = title.flatMap((token, i) => token !== tokens[i] ? [i] : []);
    return diffs.length === 1 && wordPattern.test(tokens[diffs[0]]) && wordPattern.test(title[diffs[0]])
      && oneEdit(tokens[diffs[0]], title[diffs[0]]);
  })).map(product => product._id);
}
