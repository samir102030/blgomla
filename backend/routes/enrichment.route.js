import express from "express";
import mongoose from "mongoose";
import Product from "../models/product.model.js";
import { protectRoute, requirePermission } from "../middleware/auth.middleware.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";
import { reachesAllStores } from "../utils/permissions.js";
import { maxEnrichmentRows, parseEnrichmentCsv } from "../utils/enrichmentCsv.js";
import { isIsolatedDatabase } from "../utils/isolatedDatabase.js";

const router = express.Router();
const limits = { nameAr: 240, metaTitle: 180, metaDescription: 300 };
const fields = Object.keys(limits);
const batchSize = 30;
const visibleCatalogue = { deleted: { $ne: true }, audience: { $in: [null, "public", "electronics"] } };
const blankText = { $in: [null, "", /^\s+$/] };
const qualityQueues = {
  metadata: { $or: fields.map(field => ({ [field]: blankText })) },
  nameAr: { nameAr: blankText },
  seo: { $or: [{ metaTitle: blankText }, { metaDescription: blankText }] },
  compatibility: { attributes: { $not: { $elemMatch: { name: /compatibility|compatible with|التوافق/i } } } },
  attributes: { "attributes.0": { $exists: false } },
  brand: { brand: null },
  description: { description: blankText, descriptionAr: blankText },
  images: { "images.0.url": blankText },
  price: { $or: [{ price: null }, { price: { $lte: 0 } }] },
};
const projection = ["name", "sku", ...fields].join(" ");
const valueOf = (row, field) => row[field] ?? null;
const idPattern = /^[0-9a-f]{24}$/i;
const collection = () => mongoose.connection.db.collection("catalogue_enrichment_batches");
const bad = (message, status = 400) => Object.assign(new Error(message), { status });

router.use(protectRoute, requirePermission("products.edit"), async (req, res, next) => {
  try {
    if (!(await reachesAllStores(req.user)) || await scopedCategoryIds(req.user)) {
      return res.status(403).json({ message: "Platform catalogue access required" });
    }
    if (process.env.CATALOGUE_ENRICHMENT_ENABLED !== "1" || !isIsolatedDatabase(mongoose.connection.name)) {
      return res.status(503).json({ message: "Catalogue enrichment requires isolated staging" });
    }
    res.set("Cache-Control", "no-store");
    return next();
  } catch (error) {
    return next(error);
  }
});

router.get("/candidates", controllerWrapper("enrichmentCandidates", async (req, res) => {
  const { after, issue = "metadata" } = req.query;
  if (after && (typeof after !== "string" || !idPattern.test(after))) throw bad("Invalid product cursor");
  if (typeof issue !== "string" || !Object.hasOwn(qualityQueues, issue)) throw bad("Invalid catalogue issue");
  const records = await Product.find({ ...visibleCatalogue, ...qualityQueues[issue],
    ...(after ? { _id: { $gt: after } } : {}),
  }).select(projection).sort({ _id: 1 }).limit(batchSize + 1).lean();
  const data = records.slice(0, batchSize);
  return res.json({ data, next: records.length > batchSize ? String(data.at(-1)._id) : null });
}));

router.get("/batches", controllerWrapper("enrichmentBatches", async (req, res) => {
  const after = req.query.after;
  if (after && (typeof after !== "string" || !idPattern.test(after))) throw bad("Invalid batch cursor");
  const records = await collection().find(after ? { _id: { $lt: new mongoose.Types.ObjectId(after) } } : {})
    .sort({ _id: -1 }).limit(batchSize + 1).toArray();
  const data = records.slice(0, batchSize);
  return res.json({ data, next: records.length > batchSize ? String(data.at(-1)._id) : null });
}));

const identity = item => `${item.productId}:${item.field}`;
async function proposals(items, max = batchSize, previous = []) {
  if (!Array.isArray(items) || !items.length || items.length > max) throw bad(`Expected 1–${max} proposals`);
  const seen = new Set();
  const entries = items.map(item => {
    if (!item || typeof item.productId !== "string" || !idPattern.test(item.productId) ||
        typeof item.field !== "string" || !Object.hasOwn(limits, item.field) ||
        typeof item.value !== "string" || !item.value.trim() ||
        item.value.trim().length > limits[item.field] || typeof item.source !== "string" ||
        !item.source.trim() || item.source.trim().length > 500) throw bad("Invalid proposal or evidence source");
    const entry = { productId: new mongoose.Types.ObjectId(item.productId), field: item.field,
      after: item.value.trim(), source: item.source.trim(), confidence: "review_required" };
    const key = identity(entry);
    if (seen.has(key)) throw bad("Duplicate field for the same product");
    seen.add(key);
    return entry;
  });
  const ids = [...new Set(entries.map(entry => String(entry.productId)))];
  const records = await Product.find({ ...visibleCatalogue, _id: { $in: ids } }).select(projection).lean();
  const products = new Map(records.map(product => [String(product._id), product]));
  const previousEntries = new Map(previous.map(entry => [identity(entry), entry]));
  return entries.map(entry => {
    const product = products.get(String(entry.productId));
    if (!product) throw bad("Catalogue product unavailable", 404);
    const original = previousEntries.get(identity(entry));
    return { ...entry, sku: original ? original.sku : product.sku ?? null,
      name: original ? original.name : product.name,
      before: original ? original.before : valueOf(product, entry.field) };
  });
}

function makeDraft(items, reviewer, source) {
  const at = new Date();
  return { items, status: "draft", revision: 1, createdAt: at,
    history: [{ action: "draft", reviewer, source, at }] };
}

router.post("/batches", controllerWrapper("enrichmentDraft", async (req, res) => {
  const draft = makeDraft(await proposals(req.body?.items), req.user._id, "manual");
  const { insertedId } = await collection().insertOne(draft);
  return res.status(201).json({ data: { ...draft, _id: insertedId } });
}));

router.post("/batches/import", controllerWrapper("enrichmentImport", async (req, res) => {
  const entries = await proposals(await parseEnrichmentCsv(req.body?.csv), maxEnrichmentRows);
  const drafts = [];
  for (let i = 0; i < entries.length; i += batchSize) {
    drafts.push(makeDraft(entries.slice(i, i + batchSize), req.user._id, "csv"));
  }
  await mongoose.connection.transaction(session => collection().insertMany(drafts, { session }));
  return res.status(201).json({ data: drafts, proposals: entries.length });
}));

const revisionFilter = (revision) => revision === 1
  ? { $or: [{ revision: 1 }, { revision: { $exists: false } }] }
  : { revision };

router.put("/batches/:id", controllerWrapper("enrichmentEdit", async (req, res) => {
  const { id } = req.params;
  const { revision, items } = req.body ?? {};
  if (!idPattern.test(id) || !Number.isSafeInteger(revision) || revision < 1 || revision >= 100) {
    throw bad("A valid editable batch and revision are required");
  }
  const match = { _id: new mongoose.Types.ObjectId(id), status: "draft", ...revisionFilter(revision) };
  const batch = await collection().findOne(match);
  if (!batch) throw bad("Batch changed or unavailable", 409);
  const entries = await proposals(items, batchSize, batch.items);
  const updated = await collection().findOneAndUpdate(match, {
    $set: { items: entries, revision: revision + 1 },
    $push: { history: { action: "edit", reviewer: req.user._id, at: new Date(), fromRevision: revision,
      previousItems: batch.items } },
  }, { returnDocument: "after" });
  if (!updated) throw bad("Batch changed or unavailable", 409);
  return res.json({ data: updated });
}));

router.post("/batches/:id/:action", requirePermission("products.approve"), controllerWrapper("enrichmentDecision", async (req, res) => {
  const { id, action } = req.params;
  if (!idPattern.test(id) || !["apply", "reject", "rollback", "preview"].includes(action)) throw bad("Invalid batch action");
  const batchId = new mongoose.Types.ObjectId(id);
  const rollback = action === "rollback";
  const from = rollback ? "applied" : "draft";
  const revision = req.body?.revision;
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1 || revision > 100)) throw bad("Invalid revision");
  const matchBatch = { _id: batchId, status: from, ...(revision === undefined ? {} : revisionFilter(revision)) };
  const status = { apply: "applied", reject: "rejected", rollback: "rolled_back" };
  const classify = async (batch, session) => {
    const checks = [];
    for (const item of batch.items) {
      const expected = rollback ? item.after : item.before;
      const effective = rollback ? item.before : item.after;
      const match = { _id: item.productId, name: item.name, sku: item.sku, deleted: { $ne: true },
        audience: { $in: [null, "public", "electronics"] }, [item.field]: expected };
      const product = await Product.exists(match).session(session);
      checks.push({ item, match, expected, effective, conflict: !product });
    }
    return checks;
  };
  if (action === "preview") {
    const batch = await collection().findOne(matchBatch);
    if (!batch) throw bad("Draft batch unavailable", 409);
    const checks = await classify(batch, null);
    return res.json({ data: checks.map(({ match, ...check }) => check) });
  }
  await mongoose.connection.transaction(async session => {
    const batch = await collection().findOne(matchBatch, { session });
    if (!batch) throw bad("Batch changed or unavailable", 409);
    if (action !== "reject") {
      const checks = await classify(batch, session);
      if (checks.some(check => check.conflict)) throw bad("A source value changed. Create a new review batch.", 409);
      for (const { item, match, effective } of checks) {
        const update = effective === null ? { $unset: { [item.field]: "" } } : { $set: { [item.field]: effective } };
        const changed = await Product.updateOne(match, update, { session, runValidators: true });
        if (changed.matchedCount !== 1) throw bad("A source value changed", 409);
      }
    }
    const changed = await collection().updateOne(
      matchBatch,
      { $set: { status: status[action] }, $push: { history: { action, reviewer: req.user._id, at: new Date() } } },
      { session },
    );
    if (changed.matchedCount !== 1) throw bad("Batch changed", 409);
  });
  return res.json({ status: status[action] });
}));

export default router;
