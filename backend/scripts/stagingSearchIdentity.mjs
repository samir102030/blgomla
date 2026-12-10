// Usage: BELGMLA_STAGING_SEARCH_URI=mongodb://127.0.0.1:27039/belgmla_staging_rc5 \
// node backend/scripts/stagingSearchIdentity.mjs [backfill|verify|rollback] [max-batches]
import mongoose from "mongoose";
import { identityKey, modelKeys } from "../utils/catalogueIdentity.js";

const uri = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (uri.protocol !== "mongodb:" || uri.hostname !== "127.0.0.1"
    || uri.username || uri.password || uri.search
    || !/^\/belgmla_staging_[a-z0-9_]+$/.test(uri.pathname)) {
  throw new Error("Use a dedicated loopback belgmla_staging_* database");
}

const command = process.argv[2] ?? "backfill";
const maxBatches = process.argv[3] === undefined ? Infinity : Number(process.argv[3]);
if (!["backfill", "verify", "rollback"].includes(command) || !(maxBatches >= 1)) throw new Error("Invalid command or batch limit");

const client = await new mongoose.mongo.MongoClient(uri.href, { directConnection: true }).connect();
try {
  const db = client.db(uri.pathname.slice(1));
  const products = db.collection("products");
  const migrations = db.collection("searchMigrations");
  const migration = "searchIdentityV1";
  if (command === "rollback") {
    for (const name of ["searchSku_v1", "searchModels_v1"]) {
      try { await products.dropIndex(name); } catch (error) { if (error.code !== 27) throw error; }
    }
    const removed = await products.updateMany({}, { $unset: { searchSku: "", searchModels: "" } });
    await migrations.deleteOne({ _id: migration });
    console.log(JSON.stringify({ rolledBack: removed.modifiedCount }));
  } else if (command === "verify") {
    let count = 0;
    let inconsistent = 0;
    for await (const row of products.find({}, { projection: { sku: 1, attributes: 1, searchSku: 1, searchModels: 1 } })) {
      count++;
      if ((row.searchSku ?? "") !== identityKey(row.sku)
          || JSON.stringify(row.searchModels ?? []) !== JSON.stringify(modelKeys(row.attributes))) inconsistent++;
    }
    console.log(JSON.stringify({ count, inconsistent, indexes: (await products.indexes()).map(index => index.name) }));
    if (inconsistent) process.exitCode = 1;
  } else {
    let last = (await migrations.findOne({ _id: migration }))?.last ?? null;
    let processed = 0;
    let complete = false;
    for (let batch = 0; batch < maxBatches; batch++) {
      const rows = await products.find(last ? { _id: { $gt: last } } : {}, {
        projection: { sku: 1, attributes: 1 },
      }).sort({ _id: 1 }).limit(300).toArray();
      if (!rows.length) { complete = true; break; }
      const writes = await products.bulkWrite(rows.map(row => ({
        updateOne: {
          filter: {
            _id: row._id,
            sku: row.sku === undefined ? { $exists: false } : { $eq: row.sku },
            attributes: row.attributes === undefined ? { $exists: false } : { $eq: row.attributes },
          },
          update: {
            $set: { searchModels: modelKeys(row.attributes), ...(row.sku ? { searchSku: identityKey(row.sku) } : {}) },
            ...(!row.sku ? { $unset: { searchSku: "" } } : {}),
          },
        },
      })), { ordered: false });
      if (writes.matchedCount !== rows.length) throw new Error("Products changed during batch. Retry from saved checkpoint.");
      processed += rows.length;
      last = rows.at(-1)._id;
      await migrations.updateOne({ _id: migration }, { $set: { last, complete: false } }, { upsert: true });
    }
    if (complete) {
      await products.createIndex({ sku: 1 }, { unique: true, sparse: true });
      await products.createIndex({ searchSku: 1 }, { name: "searchSku_v1" });
      await products.createIndex({ searchModels: 1 }, { name: "searchModels_v1" });
      await migrations.updateOne({ _id: migration }, { $set: { complete } }, { upsert: true });
    }
    console.log(JSON.stringify({ processed, last, complete }));
  }
} finally {
  await client.close();
}
