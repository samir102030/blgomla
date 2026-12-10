import express from "express";
import mongoose from "mongoose";
import Order from "../models/order.model.js";
import Product from "../models/product.model.js";
import { protectRoute, requirePermission } from "../middleware/auth.middleware.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { reachesAllStores } from "../utils/permissions.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";
import { runtimeMetrics } from "../utils/runtimeMetrics.js";

const router = express.Router();
router.use(protectRoute, requirePermission("analytics.view"));
router.get("/system-health", controllerWrapper("systemHealth", async (req, res) => {
  if (!(await reachesAllStores(req.user)) || await scopedCategoryIds(req.user)) {
    return res.status(403).json({ message: "Platform analytics access required" });
  }
  res.set("Cache-Control", "no-store");
  return res.json({ ...runtimeMetrics(), databaseConnected: mongoose.connection.readyState === 1 });
}));
router.get("/vendor-overview", controllerWrapper("vendorOverview", async (req, res) => {
  if (req.user.role !== "store" || !req.store?._id) return res.status(403).json({ message: "Vendor access required" });
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const store = req.store._id;
  const since = new Date(Date.now() - days * 86_400_000);
  const active = { store, deleted: { $ne: true }, isActive: true };
  const [lowStock, status, topProducts] = await Promise.all([
    Product.find({ ...active, audience: { $in: [null, "public", "electronics"] }, stock: { $gte: 0, $lte: 5 } })
      .select("name nameAr sku stock").sort({ stock: 1, _id: 1 }).limit(25).lean(),
    Order.aggregate([{ $match: { store, createdAt: { $gte: since } } },
      { $group: { _id: "$status", orders: { $sum: 1 },
        paidOrderValue: { $sum: { $cond: [{ $eq: ["$isPaid", true] }, "$totalPrice", 0] } } } }]),
    Order.aggregate([{ $match: { store, status: "delivered", createdAt: { $gte: since } } },
      { $unwind: "$orderItems" }, { $group: { _id: "$orderItems.product", units: { $sum: "$orderItems.quantity" } } },
      { $lookup: { from: "products", localField: "_id", foreignField: "_id", as: "product",
        pipeline: [{ $match: { store } }, { $project: { name: 1, nameAr: 1, sku: 1 } }] } },
      { $unwind: "$product" }, { $sort: { units: -1, _id: 1 } }, { $limit: 12 }]),
  ]);
  res.set("Cache-Control", "no-store");
  return res.json({ days, lowStock, status, topProducts });
}));

export default router;
