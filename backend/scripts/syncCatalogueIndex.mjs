import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Product from "../models/product.model.js";
import Category from "../models/category.model.js";
import Brand from "../models/brand.model.js";
import {
  catalogueLabels, createMeiliClient, indexDocument, indexedFields, searchAttributes, publicCatalogueFilter,
} from "../utils/catalogueIndex.js";

import { isIsolatedDatabase } from "../utils/isolatedDatabase.js";

const mode = process.argv[2] || "--watch";
if (!["--watch", "--reindex"].includes(mode)) throw new Error("Usage: syncCatalogueIndex.mjs [--watch|--reindex]");
const source = process.env.MEILI_SOURCE_DATABASE;
if (process.env.MEILI_ALLOW_INDEX_WRITES !== "1" ||
    !isIsolatedDatabase(source) || !process.env.MONGO_URI) {
  throw new Error("Use an explicitly configured isolated database before enabling index writes");
}

const engine = createMeiliClient({
  origin: process.env.MEILI_URL, key: process.env.MEILI_WRITE_KEY, index: process.env.MEILI_INDEX, timeout: 5000,
});
const alias = `/indexes/${engine.index}`;
const documents = path => `${path}/documents`;
const owner = randomUUID();
const modified = () => new Date(Date.now() + 180_000);
let shuttingDown = false;
let stream;
process.once("SIGINT", () => { shuttingDown = true; });
process.once("SIGTERM", () => { shuttingDown = true; });

async function run() {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 4000, maxPoolSize: 4 });
  const db = mongoose.connection.db;
  if (db.databaseName !== source) throw new Error("Connected database does not match MEILI_SOURCE_DATABASE");
  const state = db.collection("catalogue_search_index_state");
  const lock = await state.findOneAndUpdate(
    { _id: engine.index, $or: [{ expiresAt: { $lt: new Date() } }, { expiresAt: { $exists: false } }] },
    { $set: { owner, expiresAt: modified() } }, { upsert: true, returnDocument: "after" },
  ).catch(error => {
    if (error.code === 11000) throw new Error("A catalogue index worker already owns this index");
    throw error;
  });
  if (lock?.owner !== owner) throw new Error("Could not obtain index worker lease");
  const checkpoint = { _id: engine.index, owner };
  let lastRenew = 0;
  const renew = async () => {
    if (Date.now() - lastRenew < 10_000) return;
    const result = await state.updateOne(checkpoint, { $set: { expiresAt: modified() } });
    if (result.matchedCount !== 1) throw new Error("Index worker lease lost");
    lastRenew = Date.now();
  };
  const wait = async (path, method, data) => engine.wait(await engine.request(path, { method, body: data }));
  const labels = async () => (await Promise.all([
    Category.find({ deleted: { $ne: true } }).select("name nameAr").lean(),
    Brand.find({ isActive: true, deleted: { $ne: true } }).select("name nameAr").lean(),
  ])).map(catalogueLabels);
  let vocabulary;

  async function ensureAlias() {
    try {
      await engine.request(alias);
    } catch (error) {
      if (error.statusCode !== 404) throw error;
      await wait("/indexes", "POST", { uid: engine.index, primaryKey: "id" });
    }
  }
  async function reindex() {
    await renew();
    const { $clusterTime } = await db.command({ hello: 1 });
    if (!$clusterTime?.clusterTime) throw new Error("Catalogue synchronization requires a replica set");
    const snapshotTime = $clusterTime.clusterTime;
    const name = `${engine.index.slice(0, 46)}_build_${owner.replaceAll("-", "").slice(0, 8)}`;
    const target = `/indexes/${name}`;
    await wait("/indexes", "POST", { uid: name, primaryKey: "id" });
    try {
      await wait(`${target}/settings`, "PATCH", {
        searchableAttributes: searchAttributes,
        displayedAttributes: ["id", "fingerprint"],
        typoTolerance: { disableOnAttributes: ["sku"] },
        pagination: { maxTotalHits: 1000 },
      });
      vocabulary = await labels();
      const cursor = Product.find(publicCatalogueFilter).select(indexedFields).lean().cursor({ batchSize: 500 });
      let batch = [];
      let count = 0;
      try {
        for await (const row of cursor) {
          batch.push(indexDocument(row, vocabulary));
          if (batch.length < 500) continue;
          await renew();
          await wait(documents(target), "POST", batch);
          count += batch.length;
          batch = [];
        }
        if (batch.length) {
          await wait(documents(target), "POST", batch);
          count += batch.length;
        }
      } finally {
        await cursor.close();
      }
      await renew();
      await ensureAlias();
      await wait("/swap-indexes", "POST", [{ indexes: [engine.index, name] }]);
      await state.updateOne(checkpoint, { $set: { snapshotTime }, $unset: { token: "" } });
      console.info(JSON.stringify({ event: "catalogue_reindexed", count }));
      return { snapshotTime };
    } finally {
      await wait(target, "DELETE").catch(() => console.warn("Unable to clean temporary catalogue index"));
    }
  }
  try {
    let saved = await state.findOne(checkpoint);
    if (mode === "--reindex") {
      await reindex();
      return;
    }
    try {
      await engine.request(alias);
    } catch (error) {
      if (error.statusCode !== 404) throw error;
      saved = await reindex();
    }
    if (!saved?.snapshotTime) saved = await reindex();
    vocabulary ??= await labels();
    while (!shuttingDown) {
      stream = db.watch([{ $match: { "ns.coll": { $in: ["products", "categories", "brands"] } } }], {
        ...(saved.token ? { resumeAfter: saved.token } : { startAtOperationTime: saved.snapshotTime }),
        maxAwaitTimeMS: 1000,
      });
      try {
        while (!shuttingDown) {
          await renew();
          const change = await stream.tryNext();
          if (!change) continue;
          if (change.ns.coll !== "products" || !change.documentKey?._id) {
            saved = await reindex();
            saved.token = change._id;
            await state.updateOne(checkpoint, { $set: { token: saved.token } });
            break;
          }
          const id = change.documentKey._id;
          const row = await Product.findOne({ ...publicCatalogueFilter, _id: id }).select(indexedFields).lean();
          if (row) await wait(documents(alias), "POST", [indexDocument(row, vocabulary)]);
          else await wait(`${documents(alias)}/${id}`, "DELETE");
          saved.token = change._id;
          await state.updateOne(checkpoint, { $set: { token: saved.token } });
          console.info(JSON.stringify({ event: "catalogue_change_indexed", operation: change.operationType }));
        }
      } catch (error) {
        if ([260, 286].includes(error.code)) saved = await reindex();
        else {
          console.warn(JSON.stringify({ event: "catalogue_sync_retry" }));
          await new Promise(resolve => setTimeout(resolve, 1500));
        }
      } finally {
        await stream.close();
      }
    }
  } finally {
    await state.updateOne(checkpoint, { $unset: { owner: "", expiresAt: "" } });
  }
}
try {
  await run();
} catch (error) {
  console.error(error.name, error.code || (error.message.startsWith("Use an explicitly") ? "isolation_required" : "index_worker_failed"));
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
