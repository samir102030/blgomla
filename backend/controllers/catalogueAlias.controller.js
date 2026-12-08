import mongoose from "mongoose";
import Category from "../models/category.model.js";
import Brand from "../models/brand.model.js";
import { pooledCategoryIds } from "../utils/categoryTree.js";
import { foldShoppingQuery } from "../utils/catalogueUnderstanding.js";
import { knowledgeEnabled } from "../utils/catalogueKnowledge.js";
import { controllerWrapper } from "../utils/wrappers.js";

const targets = { brand: Brand, category: Category };
const aliases = () => mongoose.connection.db.collection("catalogueSearchAliases");

export async function catalogueAliasPlan(raw) {
  const key = foldShoppingQuery(raw);
  if (!key || !knowledgeEnabled()) return null;
  const alias = await aliases().findOne({ _id: key, active: true }, { projection: { kind: 1, target: 1 } });
  if (!alias || !Object.hasOwn(targets, alias.kind)) return null;
  const active = await targets[alias.kind].exists({ _id: alias.target, isActive: true, deleted: { $ne: true } });
  if (!active) return null;
  const ids = alias.kind === "category" ? await pooledCategoryIds([String(alias.target)]) : [alias.target];
  const categoryIds = ids.map(id => new mongoose.Types.ObjectId(String(id)));
  return { clauses: [{ [alias.kind]: { $in: categoryIds } }], rank: null, understood: { intent: "alias" } };
}

export const getCatalogueAliases = controllerWrapper("getCatalogueAliases", async (_req, res) => {
  if (!knowledgeEnabled()) return res.status(404).json({ success: false });
  const data = await aliases().find({}).sort({ updatedAt: -1, _id: 1 }).limit(200).toArray();
  res.json({ success: true, data });
});

export const putCatalogueAlias = controllerWrapper("putCatalogueAlias", async (req, res) => {
  if (!knowledgeEnabled()) return res.status(404).json({ success: false });
  const { phrase, kind, target, active } = req.body ?? {};
  if (typeof phrase !== "string" || phrase.length > 80 || typeof active !== "boolean") {
    return res.status(400).json({ success: false, message: "Invalid search alias" });
  }
  const key = foldShoppingQuery(phrase);
  if (key.length < 2 || !/[\p{L}\p{N}]/u.test(key)) {
    return res.status(400).json({ success: false, message: "Invalid search alias" });
  }
  const time = new Date();
  if (active) {
    if (typeof kind !== "string" || !Object.hasOwn(targets, kind) || !mongoose.isObjectIdOrHexString(target)) {
      return res.status(400).json({ success: false, message: "Invalid alias target" });
    }
    const targetId = new mongoose.Types.ObjectId(target);
    if (!await targets[kind].exists({ _id: targetId, isActive: true, deleted: { $ne: true } })) {
      return res.status(404).json({ success: false, message: "Alias target is unavailable" });
    }
    await aliases().updateOne({ _id: key }, {
      $set: { phrase: phrase.trim(), kind, target: targetId, active: true, updatedAt: time },
      $push: { history: { action: "save", kind, target: targetId, by: req.user._id, at: time } },
    }, { upsert: true });
  } else {
    const change = await aliases().updateOne({ _id: key, active: true }, {
      $set: { active: false, updatedAt: time },
      $push: { history: { action: "disable", by: req.user._id, at: time } },
    });
    if (!change.matchedCount) return res.status(404).json({ success: false, message: "Alias does not exist" });
  }
  res.json({ success: true });
});
