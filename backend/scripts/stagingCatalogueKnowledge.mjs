import mongoose from "mongoose";
import { readFile } from "node:fs/promises";
import { buildKnowledgeDocument, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1" || uri.username || uri.password
    || uri.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname)) {
  throw new Error("A dedicated local belgmla_staging_* database is required");
}

const reviews = process.argv[2] ? JSON.parse(await readFile(process.argv[2], "utf8")) : [];
for (const review of reviews) {
  if (!/^[a-f0-9]{24}$/.test(review.productId) || typeof review.sku !== "string" || typeof review.specs !== "object") {
    throw new Error("Every review requires a product ID, exact SKU and specs");
  }
}
const byProduct = Map.groupBy(reviews, entry => entry.productId);
const client = await new mongoose.mongo.MongoClient(uri.href, { directConnection: true }).connect();
try {
  const db = client.db(uri.pathname.slice(1));
  const products = db.collection("products");
  for (const [id, entries] of byProduct) {
    const product = await products.findOne({ _id: new mongoose.Types.ObjectId(id) });
    if (!product) throw new Error(`Reviewed product is missing: ${id}`);
    buildKnowledgeDocument(product, entries, new Date());
  }
  // Build a fresh collection, then replace the previous ready snapshot atomically.
  // A failed run never starts serving incomplete knowledge.
  const scratch = await db.createCollection(`catalogueSearchDocuments_build_${new mongoose.Types.ObjectId()}`);
  const counts = { products: 0, anyClaim: 0, verifiedProducts: 0, verifiedAttributes: 0, rawFields: {} };
  const fields = ["sku", "model", "manufacturer", "brand", "name", "nameAr", "description", "descriptionAr", "category", "subcategory", "attributes", "price", "stock", "images", "datasheetUrl", "compatibility"];
  try {
    let digest = [];
    const checkedAt = new Date();
    for await (const product of products.find({}, { projection: Object.fromEntries(fields.map(field => [field, 1])) })) {
      const knowledge = buildKnowledgeDocument(product, byProduct.get(String(product._id)) ?? [], checkedAt);
      digest.push(knowledge);
      for (const field of fields) {
        const value = product[field];
        if (value !== undefined && value !== null && value !== "" && (!Array.isArray(value) || value.length)) {
          counts.rawFields[field] = (counts.rawFields[field] ?? 0) + 1;
        }
      }
      const claims = Object.values(knowledge.claims);
      const verified = claims.filter(claim => claim.verificationStatus === "verified").length;
      counts.products++;
      counts.anyClaim += Number(claims.length > 0);
      counts.verifiedProducts += Number(verified > 0);
      counts.verifiedAttributes += verified;
      if (digest.length >= 250) {
        await scratch.insertMany(digest);
        digest = [];
      }
    }
    if (digest.length) await scratch.insertMany(digest);
    await scratch.createIndex({ modelKey: 1 }, { sparse: true });
    await scratch.rename(KNOWLEDGE_COLLECTION, { dropTarget: true });
  } catch (error) {
    await scratch.drop().catch(() => {});
    throw error;
  }
  console.log(JSON.stringify(counts));
} finally {
  await client.close();
}
