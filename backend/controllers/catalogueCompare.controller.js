import mongoose from "mongoose";
import Product from "../models/product.model.js";
import { bindingFor, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";
import { compatibilityRelations, evaluateCompatibility } from "../utils/catalogueCompatibility.js";
import { ANY_AUDIENCE } from "../utils/electronicsVisibility.js";
import { controllerWrapper } from "../utils/wrappers.js";

export const compareCatalogueEvidence = controllerWrapper("compareCatalogueEvidence", async (req, res) => {
  const { ids, relation } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 4
      || ids.some(id => typeof id !== "string" || !/^[0-9a-f]{24}$/i.test(id))
      || new Set(ids.map(id => id.toLowerCase())).size !== ids.length
      || (relation !== undefined && !compatibilityRelations.includes(relation))) {
    return res.status(400).json({ success: false, message: "Invalid catalogue comparison" });
  }
  const keys = ids.map(id => new mongoose.Types.ObjectId(id));
  const [products, evidence] = await Promise.all([
    Product.find({ _id: { $in: keys }, isActive: true, approvalStatus: "approved", deleted: false, audience: ANY_AUDIENCE })
      .select("_id name nameAr sku brand category").lean(),
    mongoose.connection.db.collection(KNOWLEDGE_COLLECTION).find({ _id: { $in: keys } },
      { projection: { binding: 1, "catalogue.model": 1, claims: 1 } }).toArray(),
  ]);
  const byId = new Map(evidence.map(doc => [String(doc._id), doc]));
  const results = new Map(products.map(product => {
    const doc = byId.get(String(product._id));
    const current = doc && bindingFor(product).every((value, i) => value === doc.binding[i]);
    const facts = current ? Object.fromEntries(Object.entries(doc.claims).flatMap(([field, claim]) =>
      claim.verificationStatus === "verified"
        ? [[field, { value: claim.value, unit: claim.unit, source: claim.source.reference }]]
        : [])) : {};
    return [String(product._id), { id: String(product._id), model: current ? doc.catalogue.model : null, facts }];
  }));
  const data = ids.map(id => results.get(id.toLowerCase())).filter(Boolean);
  res.json({ success: true, data, compatibility: relation && data.length === 2 ? evaluateCompatibility(relation, data[0], data[1]) : null });
});
