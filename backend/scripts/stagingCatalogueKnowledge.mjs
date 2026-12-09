import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { buildKnowledgeDocument, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1" || uri.username || uri.password
    || uri.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname)) {
  throw new Error("A dedicated local belgmla_staging_* database is required");
}

const filename = process.argv[2];
const maxBatches = Number(process.env.BELGMLA_KNOWLEDGE_MAX_BATCHES ?? Infinity);
if (!(maxBatches > 0)) throw new Error("Max batches must be positive");
const reviews = filename ? JSON.parse(await readFile(filename, "utf8")) : [];
for (const review of reviews) {
  if (!/^[a-f0-9]{24}$/.test(review.productId) || typeof review.sku !== "string" || !review.specs || typeof review.specs !== "object") {
    throw new Error("Every review requires a product ID, exact SKU and specs");
  }
}
const hash = input => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const generation = hash(["phase11-title-3", reviews]).slice(0, 24);
const byProduct = Map.groupBy(reviews, entry => entry.productId);
const client = await new mongoose.mongo.MongoClient(uri.href, { directConnection: true }).connect();
try {
  const db = client.db(uri.pathname.slice(1));
  const products = db.collection("products");
  const live = db.collection(KNOWLEDGE_COLLECTION);
  const checkpoint = db.collection("catalogueKnowledgeBuilds");
  const categories = new Map((await db.collection("categories").find({}, { projection: { name: 1 } }).toArray())
    .map(row => [String(row._id), row.name]));
  const fields = ["sku", "model", "manufacturer", "brand", "name", "nameAr", "description", "descriptionAr", "category", "subcategory",
    "attributes", "price", "stock", "images", "datasheetUrl", "compatibility"];
  const projection = Object.fromEntries(fields.map(field => [field, 1]));
  const checkedAt = new Date();
  const count = await products.countDocuments();
  await products.createIndex({ name: 1 });
  await products.createIndex({ nameAr: 1 });
  for (const [id, entries] of byProduct) {
    const product = await products.findOne({ _id: new mongoose.Types.ObjectId(id) }, { projection });
    if (!product) throw new Error(`Reviewed product is missing: ${id}`);
    buildKnowledgeDocument({ ...product, categoryName: categories.get(String(product.category)) }, entries, checkedAt);
  }

  const scratch = db.collection(`${KNOWLEDGE_COLLECTION}_build_${generation}`);
  const state = await checkpoint.findOne({ _id: generation });
  let last = state?.complete ? undefined : state?.last;
  let rebuilt = state?.complete ? 0 : state?.rebuilt ?? 0;
  let reused = state?.complete ? 0 : state?.reused ?? 0;
  for (let n = 0; n < maxBatches; n++) {
    const batch = await products.find(last ? { _id: { $gt: last } } : {}, { projection }).sort({ _id: 1 }).limit(250).toArray();
    if (!batch.length) {
      if (await scratch.countDocuments() !== count || await products.countDocuments() !== count) {
        throw new Error("Source count changed during the build. Use a frozen staging snapshot.");
      }
      await scratch.createIndex({ modelKey: 1 }, { sparse: true });
      await scratch.createIndex({ titleKeys: 1 });
      await scratch.createIndex({ typoKeys: 1 });
      await scratch.createIndex({ prefixKeys: 1 });
      await scratch.rename(KNOWLEDGE_COLLECTION, { dropTarget: true });
      await checkpoint.updateOne({ _id: generation }, { $set: { last, rebuilt, reused, complete: true } }, { upsert: true });
      console.log(JSON.stringify({ generation, count, rebuilt, reused, complete: true }));
      break;
    }
    const previous = new Map((await live.find({ _id: { $in: batch.map(row => row._id) } }).toArray()).map(row => [String(row._id), row]));
    const writes = batch.map(product => {
      const entries = byProduct.get(String(product._id)) ?? [];
      const enriched = { ...product, categoryName: categories.get(String(product.category)) };
      const sourceDigest = hash(["phase11-title-3", enriched, entries]);
      const existing = previous.get(String(product._id));
      const cached = existing?.sourceDigest === sourceDigest;
      if (cached) reused++; else rebuilt++;
      const replacement = cached ? existing : { ...buildKnowledgeDocument(enriched, entries, checkedAt), sourceDigest };
      return { replaceOne: { filter: { _id: product._id }, replacement, upsert: true } };
    });
    await scratch.bulkWrite(writes, { ordered: false });
    last = batch.at(-1)._id;
    await checkpoint.updateOne({ _id: generation }, { $set: { last, rebuilt, reused, complete: false } }, { upsert: true });
    if (n + 1 === maxBatches) console.log(JSON.stringify({ generation, last, rebuilt, reused, complete: false }));
  }
} finally {
  await client.close();
}
