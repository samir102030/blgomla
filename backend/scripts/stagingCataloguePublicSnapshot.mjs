import mongoose from "mongoose";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1" || uri.username || uri.password
    || uri.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname) || process.argv.length < 3) {
  throw new Error("Use an empty local belgmla_staging_* database and provide JSONL exports");
}
const client = await new mongoose.mongo.MongoClient(uri.href, { directConnection: true }).connect();
const objectId = (input) => new mongoose.Types.ObjectId(input);
const validId = (input) => typeof input === "string" && /^[a-f0-9]{24}$/i.test(input);
const fields = [
  "name", "nameAr", "sku", "slug", "audience", "description", "descriptionAr", "price", "stock", "images", "model",
  "manufacturer", "datasheetUrl", "compatibility", "attributes", "features", "isActive", "approvalStatus", "deleted",
];

try {
  const db = client.db(uri.pathname.slice(1));
  const products = db.collection("products");
  if (await products.estimatedDocumentCount()) throw new Error("Staging target already contains product data");

  const category = new Map();
  const brand = new Map();
  const idFor = (cache, input) => {
    const id = typeof input === "string" ? input : input?._id;
    if (!validId(id)) return undefined;
    if (input?.name) {
      cache.set(id, { _id: objectId(id), name: input.name, nameAr: input.nameAr, slug: input.slug, isActive: true, deleted: false });
    }
    return objectId(id);
  };
  let rows = [];
  let total = 0;
  for (const file of process.argv.slice(2)) {
    const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    for await (const line of lines) {
      const row = JSON.parse(line);
      if (!validId(row._id) || row.isActive !== true || row.approvalStatus !== "approved" || row.deleted === true
          || !["public", "electronics"].includes(row.audience ?? "public")) throw new Error("Expected an approved public export");
      rows.push({
        ...Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]])),
        _id: objectId(row._id), deleted: false, audience: row.audience ?? "public",
        category: idFor(category, row.category), brand: idFor(brand, row.brand),
        subcategory: idFor(category, row.subcategory),
        ...(row.createdAt ? { createdAt: new Date(row.createdAt) } : {}),
        ...(row.updatedAt ? { updatedAt: new Date(row.updatedAt) } : {}),
      });
      if (rows.length >= 250) {
        await products.insertMany(rows);
        total += rows.length;
        rows = [];
      }
    }
  }
  if (rows.length) await products.insertMany(rows);
  total += rows.length;
  if (category.size) await db.collection("categories").insertMany([...category.values()]);
  if (brand.size) await db.collection("brands").insertMany([...brand.values()]);
  console.log(JSON.stringify({ total, categories: category.size, brands: brand.size }));
} finally {
  await client.close();
}
