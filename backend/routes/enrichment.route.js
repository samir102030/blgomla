import express from "express";
import mongoose from "mongoose";
import Product from "../models/product.model.js";
import { protectRoute, requirePermission } from "../middleware/auth.middleware.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";
import { reachesAllStores } from "../utils/permissions.js";
import { isIsolatedDatabase } from "../utils/isolatedDatabase.js";

const router = express.Router();
const limits = { nameAr: 240, metaTitle: 180, metaDescription: 300 };
const fields = Object.keys(limits);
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
  const after = req.query.after;
  if (after && (typeof after !== "string" || !idPattern.test(after))) throw bad("Invalid product cursor");
  const data = await Product.find({
    deleted: { $ne: true }, audience: { $in: [null, "public", "electronics"] },
    ...(after ? { _id: { $gt: after } } : {}),
    $or: fields.map(field => ({ [field]: { $in: [null, "", /^\s+$/] } })),
  }).select(projection).sort({ _id: 1 }).limit(30).lean();
  return res.json({ data, next: data.length === 30 ? String(data.at(-1)._id) : null });
}));

router.get("/batches", controllerWrapper("enrichmentBatches", async (_req, res) => {
  const data = await collection().find({}).sort({ createdAt: -1 }).limit(30).toArray();
  return res.json({ data });
}));

router.post("/batches", controllerWrapper("enrichmentDraft", async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || !items.length || items.length > 30) throw bad("A batch needs 1–30 proposals");
  const seen = new Set();
  const entries = [];
  for (const item of items) {
    if (!item || typeof item.productId !== "string" || !idPattern.test(item.productId) ||
        !Object.hasOwn(limits, item.field) || typeof item.value !== "string" || !item.value.trim() ||
        item.value.trim().length > limits[item.field] || typeof item.source !== "string" ||
        !item.source.trim() || item.source.length > 500) throw bad("Invalid proposal or evidence source");
    const productId = new mongoose.Types.ObjectId(item.productId);
    const key = `${productId}:${item.field}`;
    if (seen.has(key)) throw bad("Duplicate field for the same product");
    seen.add(key);
    const product = await Product.findOne({ _id: productId, deleted: { $ne: true },
      audience: { $in: [null, "public", "electronics"] } }).select(projection).lean();
    if (!product) throw bad("Catalogue product unavailable", 404);
    entries.push({ productId, sku: product.sku ?? null, name: product.name,
      field: item.field, before: valueOf(product, item.field), after: item.value.trim(),
      source: item.source.trim(), confidence: "review_required" });
  }
  const now = new Date();
  const draft = { items: entries, status: "draft", createdAt: now,
    history: [{ action: "draft", reviewer: req.user._id, at: now }] };
  const { insertedId } = await collection().insertOne(draft);
  return res.status(201).json({ data: { ...draft, _id: insertedId } });
}));

router.post("/batches/:id/:action", requirePermission("products.approve"), controllerWrapper("enrichmentDecision", async (req, res) => {
  const { id, action } = req.params;
  if (!idPattern.test(id) || !["apply", "reject", "rollback", "preview"].includes(action)) throw bad("Invalid batch action");
  const batchId = new mongoose.Types.ObjectId(id);
  const rollback = action === "rollback";
  const from = rollback ? "applied" : "draft";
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
    const batch = await collection().findOne({ _id: batchId, status: from });
    if (!batch) throw bad("Draft batch unavailable", 409);
    const checks = await classify(batch, null);
    return res.json({ data: checks.map(({ match, ...check }) => check) });
  }
  await mongoose.connection.transaction(async session => {
    const batch = await collection().findOne({ _id: batchId, status: from }, { session });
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
      { _id: batchId, status: from },
      { $set: { status: status[action] }, $push: { history: { action, reviewer: req.user._id, at: new Date() } } },
      { session },
    );
    if (changed.matchedCount !== 1) throw bad("Batch changed", 409);
  });
  return res.json({ status: status[action] });
}));

export default router;
