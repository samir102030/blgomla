import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { identityKey } from "../utils/catalogueIdentity.js";
import { reviewProduct } from "../utils/productIntelligence.js";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1" || uri.username || uri.password
    || uri.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname)) {
  throw new Error("Use a dedicated local belgmla_staging_* database");
}
const batchCap = Number(process.env.BELGMLA_REVIEW_MAX_BATCHES ?? 1000);
if (!Number.isSafeInteger(batchCap) || batchCap < 1) throw new Error("Invalid batch cap");
const client = await mongoose.mongo.MongoClient.connect(uri.href, { directConnection: true });
try {
  const db = client.db(uri.pathname.slice(1));
  const source = db.collection("products");
  const queue = db.collection("productIntelligenceReview");
  const checkpoint = db.collection("productIntelligenceState");
  const schema = "phase13-v1";
  const fields = { name: 1, nameAr: 1, attributes: 1, model: 1, manufacturerPartNumber: 1,
    sku: 1, brand: 1, category: 1, manufacturer: 1, description: 1 };
  const digest = createHash("sha256");
  for await (const row of source.find({}, { projection: fields }).sort({ _id: 1 })) digest.update(JSON.stringify(row));
  const fingerprint = digest.digest("hex");
  const state = await checkpoint.findOne({ _id: schema, fingerprint });
  let last = state?.last;
  let count = state?.count ?? 0;
  let complete = Boolean(state?.complete);
  const runKey = `${schema}:${fingerprint}`;
  for (let i = 0; !complete && i < batchCap; ++i) {
    const products = await source.find(last ? { _id: { $gt: last } } : {}, { projection: fields }).sort({ _id: 1 }).limit(250).toArray();
    if (!products.length) {
      complete = true;
    } else {
      await queue.bulkWrite(products.map(row => {
        const facts = reviewProduct(row);
        const manufacturer = row.manufacturer || (row.brand ? String(row.brand) : null);
        const group = manufacturer && facts.model.proposed && facts.model.status !== "conflicting"
          ? [identityKey(manufacturer), identityKey(facts.model.proposed.model), facts.model.hardwareRevision ?? null]
          : null;
        return { replaceOne: { filter: { _id: row._id }, replacement: {
          _id: row._id, runKey, manufacturer, group, name: row.name, sku: row.sku, category: row.category,
          ...facts,
        }, upsert: true } };
      }), { ordered: false });
      last = products.at(-1)._id;
      count += products.length;
    }
    await checkpoint.updateOne({ _id: schema }, { $set: { fingerprint, last, count, complete } }, { upsert: true });
  }
  console.log(JSON.stringify({ database: db.databaseName, runKey, count, complete }));
} finally {
  await client.close();
}
