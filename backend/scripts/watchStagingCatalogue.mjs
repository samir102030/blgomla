import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import mongoose from "mongoose";
import { buildKnowledgeDocument, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";

const target = new URL(process.env.BELGMLA_STAGING_SEARCH_URI ?? "invalid:");
if (target.protocol !== "mongodb:" || target.hostname !== "127.0.0.1" || target.username || target.password
    || target.search || !/^\/belgmla_staging_[a-z0-9_]+$/.test(target.pathname)) {
  throw new Error("Use a dedicated loopback belgmla_staging_* replica set");
}

const args = process.argv.slice(2);
const preparing = args[0] === "--prepare";
const reviews = (await Promise.all((preparing ? args.slice(1) : args).map(async file => {
  const data = JSON.parse(await readFile(file, "utf8"));
  if (!Array.isArray(data)) throw new Error("A reviews file must contain an array");
  return data;
}))).flat();
const reviewsById = Map.groupBy(reviews, review => review.productId);
const client = await new mongoose.mongo.MongoClient(target.href, { directConnection: true }).connect();
const db = client.db(target.pathname.slice(1));
const locks = db.collection("catalogueKnowledgeLocks");
const state = db.collection("catalogueKnowledgeBuilds");
const live = db.collection(KNOWLEDGE_COLLECTION);
const products = db.collection("products");
const owner = randomUUID();
const watched = ["products", "categories", "brands", "catalogueSearchAliases"];
const leaseMs = 60_000;
let acquired = false;
let stopped = false;
let stream;
const stop = () => { stopped = true; };
process.once("SIGTERM", stop);
process.once("SIGINT", stop);

async function releaseOrRenew(session) {
  const now = new Date();
  const result = await locks.updateOne({ _id: "build", owner, expires: { $gt: now } }, {
    $set: { expires: new Date(now.getTime() + leaseMs) },
  }, { session });
  if (!result.matchedCount) throw new Error("Catalogue worker no longer holds its lease");
}

async function refresh(ids) {
  const session = client.startSession();
  try {
    await session.withTransaction(async () => {
      await releaseOrRenew(session);
      const current = await products.find({ _id: { $in: ids } }, { session }).toArray();
      const categories = await db.collection("categories").find({
        _id: { $in: current.map(row => row.category).filter(Boolean) },
      }, { projection: { name: 1 }, session }).toArray();
      const names = new Map(categories.map(row => [String(row._id), row.name]));
      const byId = new Map(current.map(row => [String(row._id), row]));
      const updates = ids.map(id => {
        const row = byId.get(String(id));
        if (!row) return { deleteOne: { filter: { _id: id } } };
        const reviewsForOffer = (reviewsById.get(String(id)) ?? []).filter(review => review.sku === row.sku);
        const offer = { ...row, categoryName: names.get(String(row.category)) };
        let replacement;
        try {
          replacement = buildKnowledgeDocument(offer, reviewsForOffer, new Date());
        } catch (error) {
          // Renamed or reused product identities must not publish old evidence.
          if (!/^Review does not match product identity/.test(error.message)) throw error;
          replacement = buildKnowledgeDocument(offer, [], new Date());
        }
        return { replaceOne: { filter: { _id: id }, replacement, upsert: true } };
      });
      if (updates.length) await live.bulkWrite(updates, { session });
    });
  } finally {
    await session.endSession();
  }
}

async function apply(change) {
  const collection = change.ns?.coll;
  const id = change.documentKey?._id;
  if (!id || !["insert", "update", "replace", "delete"].includes(change.operationType)) {
    throw new Error(`Catalogue collection event ${change.operationType} requires a verified full rebuild`);
  }
  if (collection === "products") return refresh([id]);
  // Aliases are read directly and have no per-offer materialized fields.
  if (collection === "catalogueSearchAliases") return;
  const field = collection === "categories" ? "category" : "brand";
  const cursor = products.find({ [field]: id }, { projection: { _id: 1 } }).batchSize(100);
  let group = [];
  for await (const product of cursor) {
    group.push(product._id);
    if (group.length === 100) {
      await refresh(group);
      group = [];
    }
  }
  if (group.length) await refresh(group);
}

try {
  const hello = await db.command({ hello: 1 });
  if (!hello.setName || !hello.isWritablePrimary) throw new Error("Replica-set primary required for change streams");
  const now = new Date();
  await locks.updateOne({ _id: "build", expires: { $lte: now } }, {
    $set: { owner, expires: new Date(now.getTime() + leaseMs) },
  }, { upsert: true });
  acquired = true;
  if (preparing) {
    const timestamp = hello.operationTime ?? hello.$clusterTime?.clusterTime;
    if (!timestamp) throw new Error("No replica-set operation time available");
    await state.insertOne({ _id: "incremental", startAtOperationTime: timestamp, preparedAt: now });
    console.log(JSON.stringify({ prepared: true, database: db.databaseName }));
  } else {
    const checkpoint = await state.findOne({ _id: "incremental" });
    const ready = await state.findOne({ _id: "active" });
    if (!checkpoint || !ready?.publishedAt || ready.publishedAt <= checkpoint.preparedAt) {
      throw new Error("Prepare the stream before building and activating the initial generation");
    }
    stream = db.watch([{ $match: { "ns.coll": { $in: watched } } }], {
      ...(checkpoint.resumeToken ? { resumeAfter: checkpoint.resumeToken } : { startAtOperationTime: checkpoint.startAtOperationTime }),
      maxAwaitTimeMS: 1000,
    });
    console.log(JSON.stringify({ watching: true, resumed: Boolean(checkpoint.resumeToken) }));
    while (!stopped) {
      await releaseOrRenew();
      const change = await stream.tryNext();
      if (!change) continue;
      await apply(change);
      // The write is idempotent. A crash before this checkpoint replays it.
      const session = client.startSession();
      try {
        await session.withTransaction(async () => {
          await releaseOrRenew(session);
          await state.updateOne({ _id: "incremental" }, {
            $set: { resumeToken: change._id, processedAt: new Date(), collection: change.ns.coll },
          }, { session });
        });
      } finally {
        await session.endSession();
      }
    }
  }
} finally {
  await stream?.close();
  if (acquired) await locks.deleteOne({ _id: "build", owner });
  await client.close();
}
