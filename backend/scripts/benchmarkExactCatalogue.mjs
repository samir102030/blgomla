import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mongoose from "mongoose";
import { catalogueSearch, productSearchClauses } from "../utils/catalogueSearch.js";

const [portText, fixtureFile] = process.argv.slice(2);
const port = Number(portText);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535 && fixtureFile);
const client = new mongoose.mongo.MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`);
const source = client.db("belgmla_rc3_catalogue");
const target = client.db(`belgmla_staging_rc4_index_${randomUUID().replaceAll("-", "")}`);
const products = target.collection("exact_candidates");
const normalText = value => String(value ?? "").normalize("NFKC").toLowerCase()
  .replace(/[ً-ْـ]/gu, "").replace(/[أإآٱ]/gu, "ا").replace(/ى/gu, "ي").replace(/\s+/gu, " ").trim();
const normalCode = value => normalText(value).replace(/[\p{Dash_Punctuation}\s]/gu, "");
assert.equal(normalCode("KS‑3087"), normalCode("ks 3087"));
assert.equal(normalText("كآمِيرَة مراقبة"), normalText("كاميرة مراقبة"));

const visibility = { isActive: true, deleted: false, approvalStatus: "approved" };
const fixtures = JSON.parse(await readFile(fixtureFile, "utf8")).results.filter(row => row.kind === "SKU");
const results = [];
function percentile(values, p) {
  return Number(values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(3));
}
function stats(rows, key) {
  const timings = rows.map(row => row[key].ms);
  return {
    p50: percentile(timings, .5), p95: percentile(timings, .95), p99: percentile(timings, .99),
    docs: rows.reduce((sum, row) => sum + row[key].documents, 0),
    keys: rows.reduce((sum, row) => sum + row[key].keys, 0),
  };
}

try {
  const original = source.collection("products");
  const [rows, brands, categories] = await Promise.all([
    original.find({}, { projection: { sku: 1, name: 1, nameAr: 1, brand: 1, category: 1, attributes: 1,
      isActive: 1, deleted: 1, approvalStatus: 1 } }).toArray(),
    source.collection("brands").find().toArray(),
    source.collection("categories").find().toArray(),
  ]);
  assert.equal(rows.length, 16178);
  const brandNames = new Map(brands.map(row => [String(row._id), [row.name, row.nameAr]]));
  const begin = performance.now();
  await products.insertMany(rows.map(row => ({
    ...row,
    normalizedSKU: normalCode(row.sku),
    normalizedModel: (row.attributes ?? []).filter(a => /^(model|model number|الموديل|رقم الموديل)$/iu.test(a.name ?? ""))
      .map(a => normalCode(a.value)).filter(Boolean),
    normalizedTitle: [normalText(row.name), normalText(row.nameAr)].filter(Boolean),
    normalizedBrand: (brandNames.get(String(row.brand)) ?? []).map(normalText).filter(Boolean),
  })));
  const backfillMs = performance.now() - begin;
  const keys = [
    ["normalizedSKU", "sku_lookup"],
    ["normalizedModel", "model_lookup"],
    ["normalizedTitle", "title_lookup"],
    ["normalizedBrand", "brand_lookup"],
  ];
  const indexStart = performance.now();
  await products.createIndexes(keys.map(([key,name]) => ({
    key: { [key]: 1 }, name, partialFilterExpression: visibility,
  })).concat([{ key: { normalizedSKU: 1, category: 1, brand: 1 }, name: "sku_catalogue_scope",
    partialFilterExpression: visibility }]));
  const indexBuildMs = performance.now() - indexStart;
  const storage = await target.command({ collStats: products.collectionName });
  const duplicates = await products.aggregate([
    { $match: { normalizedSKU: { $ne: "" } } },
    { $group: { _id: "$normalizedSKU", n: { $sum: 1 } } },
    { $match: { n: { $gt: 1 } } }, { $count: "groups" },
  ]).toArray();
  const models = await products.countDocuments({ "normalizedModel.0": { $exists: true } });
  const sample = rows.filter(row => row.sku).slice(0, 300);
  const update = (revision, normalize) => sample.map(row => ({ updateOne: {
    filter: { _id: row._id },
    update: { $set: { revision, ...(normalize ? { normalizedSKU: normalCode(row.sku) + revision } : {}) } },
  } }));
  const writeStart = performance.now();
  await products.bulkWrite(update(1, false));
  const metadataWriteMs = performance.now() - writeStart;
  const indexedStart = performance.now();
  await products.bulkWrite(update(2, true));
  const indexedWriteMs = performance.now() - indexedStart;
  await products.bulkWrite(sample.map(row => ({ updateOne: {
    filter: { _id: row._id }, update: { $set: { normalizedSKU: normalCode(row.sku) } },
  } })));

  async function measure(collection, filter) {
    const start = performance.now();
    const matches = await collection.find(filter, { projection: { _id: 1 } }).toArray();
    const ms = performance.now() - start;
    const { executionStats: e } = await collection.find(filter, { projection: { _id: 1 } }).explain("executionStats");
    return { ms, documents: e.totalDocsExamined, keys: e.totalKeysExamined, ids: matches.map(row => String(row._id)) };
  }

  for (const { q, expected } of fixtures) {
    const originalFilter = { ...visibility, $and: productSearchClauses(catalogueSearch(q), categories, brands) };
    const exactFilter = { ...visibility, normalizedSKU: normalCode(q) };
    const before = await measure(original, originalFilter);
    const candidate = await measure(products, exactFilter);
    assert(candidate.ids.every(id => before.ids.includes(id)), q);
    results.push({ query: q, expected, before, candidate });
  }
  const scoped = await products.find({ ...visibility, normalizedSKU: normalCode(sample[0].sku),
    category: sample[0].category, brand: sample[0].brand }).explain("executionStats");
  console.log(JSON.stringify({
    count: rows.length, indexBuildMs, backfillMs, indexBytes: storage.totalIndexSize, indexes: storage.indexSizes,
    rowsWithTrustedModel: models, duplicateNormalizedSkuGroups: duplicates[0]?.groups ?? 0,
    writes: { count: sample.length, metadataWriteMs, indexedWriteMs },
    exactTop1: results.filter(row => row.candidate.ids[0] === row.expected).length,
    skuCases: results.length, before: stats(results, "before"), candidate: stats(results, "candidate"),
    scopeDocuments: scoped.executionStats.totalDocsExamined, scopeKeys: scoped.executionStats.totalKeysExamined,
    perQuery: results, outputPolicy: "Prototype returns candidates only. Public search still computes its full results and facets.",
  }, null, 2));
} finally {
  await target.dropDatabase();
  await client.close();
}
