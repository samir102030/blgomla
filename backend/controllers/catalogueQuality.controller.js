import Product from "../models/product.model.js";
import { KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { reachesAllStores } from "../utils/permissions.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";

const dimensions = {
  category: { group: "$category", from: "categories" },
  brand: { group: "$brand", from: "brands" },
  vendor: { group: "$store", from: "stores" },
  type: { group: "$knowledge.attributeSchema.family" },
};
const present = field => ({ $ne: [{ $trim: { input: { $ifNull: [field, ""] } } }, ""] });
const nonempty = field => ({ $gt: [{ $size: { $ifNull: [field, []] } }, 0] });
const countIf = expression => ({ $sum: { $cond: [expression, 1, 0] } });

export const getCatalogueQuality = controllerWrapper("getCatalogueQuality", async (req, res) => {
  if (!(await reachesAllStores(req.user)) || await scopedCategoryIds(req.user)) {
    return res.status(403).json({ success: false, message: "Platform catalogue access required" });
  }
  const { group = "category" } = req.query;
  if (typeof group !== "string" || !Object.hasOwn(dimensions, group)) {
    return res.status(400).json({ success: false, message: "Invalid coverage dimension" });
  }
  const dimension = dimensions[group];
  const fields = ["name", "nameAr", "sku", "description", "brand", "category", "attributes", "images", "store"];
  const [result, stamp] = await Promise.all([
    Product.aggregate([
      { $match: { isActive: true, deleted: false, approvalStatus: "approved" } },
      { $project: Object.fromEntries(fields.map(field => [field, 1])) },
      { $lookup: { from: KNOWLEDGE_COLLECTION, localField: "_id", foreignField: "_id",
        pipeline: [{ $project: { binding: 1, "catalogue.model": 1, attributeSchema: 1,
          evidence: { $map: {
            input: { $filter: { input: { $objectToArray: { $ifNull: ["$claims", {}] } }, as: "fact",
              cond: { $eq: ["$$fact.v.verificationStatus", "verified"] } } },
            as: "fact", in: "$$fact.k",
          } },
        } }], as: "knowledge" } },
      { $unwind: { path: "$knowledge", preserveNullAndEmptyArrays: true } },
      { $set: { evidenceCurrent: { $eq: ["$knowledge.binding",
        [{ $ifNull: ["$sku", ""] }, { $ifNull: ["$name", ""] }, { $ifNull: ["$nameAr", ""] },
          { $ifNull: [{ $toString: "$brand" }, ""] }, { $ifNull: [{ $toString: "$category" }, ""] }]] } } },
      { $group: {
        _id: dimension.group, products: { $sum: 1 },
        withArabicName: countIf(present("$nameAr")), withDescription: countIf(present("$description")),
        withModel: countIf({ $and: ["$evidenceCurrent", present("$knowledge.catalogue.model")] }),
        withBrand: countIf({ $ne: [{ $ifNull: ["$brand", null] }, null] }),
        withSpecifications: countIf(nonempty("$attributes")), withImages: countIf(nonempty("$images")),
        withVerifiedEvidence: countIf({ $and: ["$evidenceCurrent", nonempty("$knowledge.evidence")] }),
        withCompatibleModelEvidence: countIf({ $and: ["$evidenceCurrent", { $in: ["compatibleWith", { $ifNull: ["$knowledge.evidence", []] }] }] }),
      } },
      ...(dimension.from ? [
        { $lookup: { from: dimension.from, localField: "_id", foreignField: "_id", pipeline: [{ $project: { name: 1, storeName: 1 } }], as: "label" } },
        { $set: { label: { $ifNull: [{ $first: "$label.name" }, { $first: "$label.storeName" }] } } },
      ] : [{ $set: { label: "$_id" } }]),
      { $sort: { products: -1, _id: 1 } },
    ]).allowDiskUse(true),
    Product.db.db.collection("catalogueKnowledgeBuilds").findOne({ complete: true },
      { projection: { _id: 1 } }),
  ]);
  res.json({ group, environment: process.env.BELGMLA_DEPLOYMENT_ENV === "staging" ? "staging" : "production",
    population: "published", generation: stamp?._id ?? null, rows: result });
});
