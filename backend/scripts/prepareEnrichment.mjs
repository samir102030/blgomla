import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { once } from "node:events";
import mongoose from "mongoose";
import Product from "../models/product.model.js";
import { isIsolatedDatabase } from "../utils/isolatedDatabase.js";

const [output] = process.argv.slice(2);
if (!output || !process.env.MONGO_URI) throw new Error("Usage: prepareEnrichment.mjs proposals.jsonl");
const name = process.env.ENRICHMENT_SOURCE_DATABASE;
if (!isIsolatedDatabase(name)) throw new Error("Configure an isolated catalogue database");
await mongoose.connect(process.env.MONGO_URI, { maxPoolSize: 2, autoIndex: false, autoCreate: false });
let stream;
const summary = { count: 0, proposals: 0, missing: {} };
try {
  if (mongoose.connection.name !== name) throw new Error("Unexpected catalogue database");
  stream = createWriteStream(output, { flags:"wx" });
  await once(stream, "open");
  const cursor = Product.find({ deleted: { $ne:true }, audience: { $in:[null,"public","electronics"] } })
    .select("name nameAr sku slug metaTitle metaDescription brand category attributes images description descriptionAr price tags")
    .lean().cursor({ batchSize:500 });
  for await (const row of cursor) {
    summary.count++;
    const issue = {
      nameAr: !row.nameAr?.trim(), name: !row.name?.trim(), metaTitle: !row.metaTitle?.trim(),
      metaDescription: !row.metaDescription?.trim(), brand: !row.brand, category: !row.category,
      description: !row.description?.trim() && !row.descriptionAr?.trim(), images: !row.images?.some(image => image.url),
      attributes: !row.attributes?.length, priceOnRequest: !(row.price > 0),
    };
    for (const [field, missing] of Object.entries(issue)) {
      if (missing) summary.missing[field] = (summary.missing[field] || 0) + 1;
    }
    const title = row.nameAr?.trim() || row.name?.trim();
    const description = (row.descriptionAr || row.description || "").replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
    const candidates = [
      ["metaTitle", issue.metaTitle && title?.length <= 180 ? title : null, row.nameAr?.trim() ? "Product.nameAr" : "Product.name"],
      ["metaDescription", issue.metaDescription && description && description.length <= 300 ? description : null,
        row.descriptionAr ? "Product.descriptionAr" : "Product.description"],
    ];
    for (const [field, value, evidence] of candidates) {
      if (!value) continue;
      const item = { productId:String(row._id),sku:row.sku ?? null,name:row.name,field,value,
        original:row[field] ?? null,source:evidence,confidence:"copied_from_catalogue",status:"pending_review" };
      if (!stream.write(JSON.stringify(item)+"\n")) await once(stream,"drain");
      summary.proposals++;
    }
  }
  stream.end();
  await finished(stream);
  console.log(JSON.stringify(summary));
} finally {
  stream?.destroy();
  await mongoose.disconnect();
}
