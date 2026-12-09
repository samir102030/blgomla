import mongoose from "mongoose";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { buildKnowledgeDocument, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1" || uri.username || uri.password
    || uri.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname)) {
  throw new Error("A dedicated local belgmla_staging_* database is required");
}

const filenames = process.argv.slice(2);
const maxBatches = Number(process.env.BELGMLA_KNOWLEDGE_MAX_BATCHES ?? Infinity);
if (!(maxBatches > 0)) throw new Error("Max batches must be positive");
const reviews = (await Promise.all(filenames.map(async filename => {
  const entries = JSON.parse(await readFile(filename, "utf8"));
  if (!Array.isArray(entries)) throw new Error("A reviews file must contain an array");
  return entries;
}))).flat();
for (const review of reviews) {
  if (!/^[a-f0-9]{24}$/.test(review.productId) || typeof review.sku !== "string" || !review.specs || typeof review.specs !== "object") {
    throw new Error("Every review requires a product ID, exact SKU and specs");
  }
}
const hash = input => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const version = "phase12-1";
const byProduct = Map.groupBy(reviews, entry => entry.productId);
const client = await new mongoose.mongo.MongoClient(uri.href, { directConnection: true }).connect();
const db = client.db(uri.pathname.slice(1));
const locks = db.collection("catalogueKnowledgeLocks");
const owner = randomUUID();
const leaseMs = 180_000;
let acquired = false;
async function renew() {
  const now = new Date();
  const lock = await locks.updateOne({ _id: "build", owner, expires: { $gt: now } }, {
    $set: { expires: new Date(now.getTime() + leaseMs) },
  });
  if (!lock.matchedCount) throw new Error("Catalogue build lease expired");
}
try {
  const now = new Date();
  try {
    await locks.updateOne({ _id: "build", expires: { $lte: now } }, {
      $set: { owner, expires: new Date(now.getTime() + leaseMs) },
    }, { upsert: true });
    acquired = true;
  } catch (error) {
    if (error.code === 11000) throw new Error("Another catalogue build holds the lease", { cause: error });
    throw error;
  }
  const products = db.collection("products");
  const live = db.collection(KNOWLEDGE_COLLECTION);
  const checkpoint = db.collection("catalogueKnowledgeBuilds");
  const fields = ["sku", "model", "manufacturer", "brand", "name", "nameAr", "description", "descriptionAr", "category", "subcategory",
    "attributes", "price", "stock", "images", "datasheetUrl", "compatibility", "isActive", "deleted", "approvalStatus", "audience"];
  const projection = Object.fromEntries(fields.map(field => [field, 1]));
  async function fingerprint() {
    const digest = createHash("sha256");
    let count = 0;
    for await (const product of products.find({}, { projection }).sort({ _id: 1 })) {
      digest.update(hash(product));
      if (++count % 1000 === 0) await renew();
    }
    for (const collection of ["categories", "brands", "catalogueSearchAliases"]) {
      digest.update(collection);
      for await (const row of db.collection(collection).find({}).sort({ _id: 1 })) digest.update(hash(row));
    }
    return { digest: digest.digest("hex"), count };
  }
  const checkedAt = new Date();
  const source = await fingerprint();
  const categories = new Map((await db.collection("categories").find({}, { projection: { name: 1 } }).toArray())
    .map(row => [String(row._id), row.name]));
  const { count } = source;
  const generation = hash([version, reviews, source.digest]).slice(0, 24);
  await products.createIndex({ name: 1 });
  await products.createIndex({ nameAr: 1 });
  for (const [id, entries] of byProduct) {
    const product = await products.findOne({ _id: new mongoose.Types.ObjectId(id) }, { projection });
    if (!product) throw new Error(`Reviewed product is missing: ${id}`);
    buildKnowledgeDocument({ ...product, categoryName: categories.get(String(product.category)) }, entries, checkedAt);
  }

  const scratch = db.collection(`${KNOWLEDGE_COLLECTION}_build_${generation}`);
  const state = await scratch.estimatedDocumentCount() ? await checkpoint.findOne({ _id: generation }) : null;
  const active = await checkpoint.findOne({ _id: "active" });
  if (active?.generation === generation && await live.countDocuments() === count) {
    console.log(JSON.stringify({ generation, version, fingerprint: source.digest, count, complete: true, unchanged: true }));
  } else {
    let last = state?.complete ? undefined : state?.last;
    let rebuilt = state?.complete ? 0 : state?.rebuilt ?? 0;
    let reused = state?.complete ? 0 : state?.reused ?? 0;
    for (let n = 0; n < maxBatches; n++) {
      await renew();
      const batch = await products.find(last ? { _id: { $gt: last } } : {}, { projection }).sort({ _id: 1 }).limit(250).toArray();
      if (!batch.length) {
        await scratch.createIndex({ modelKey: 1 }, { sparse: true });
        await scratch.createIndex({ titleKeys: 1 });
        await scratch.createIndex({ typoKeys: 1 });
        await scratch.createIndex({ prefixKeys: 1 });
        const verified = await fingerprint();
        if (await scratch.countDocuments() !== count || verified.digest !== source.digest) {
          throw new Error("Catalogue changed during the build. The live generation was kept; restart to reconcile the new snapshot.");
        }
        await renew();
        await scratch.rename(KNOWLEDGE_COLLECTION, { dropTarget: true });
        await checkpoint.updateOne({ _id: "active" }, { $set: { generation, version, fingerprint: source.digest, count, publishedAt: new Date() } }, { upsert: true });
        await checkpoint.updateOne({ _id: generation }, { $set: { last, rebuilt, reused, complete: true } }, { upsert: true });
        console.log(JSON.stringify({ generation, version, fingerprint: source.digest, count, rebuilt, reused, complete: true }));
        break;
      }
      const previous = new Map((await live.find({ _id: { $in: batch.map(row => row._id) } }).toArray()).map(row => [String(row._id), row]));
      const writes = batch.map(product => {
        const entries = byProduct.get(String(product._id)) ?? [];
        const enriched = { ...product, categoryName: categories.get(String(product.category)) };
        const sourceDigest = hash([version, enriched, entries]);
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
  }
} finally {
  if (acquired) await locks.deleteOne({ _id: "build", owner });
  await client.close();
}
