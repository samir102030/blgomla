import Event from "../models/event.model.js";
import mongoose from "mongoose";
import { reachesAllStores } from "../utils/permissions.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";
import { controllerWrapper } from "../utils/wrappers.js";

const VALID_TYPES = [
  "view",
  "add_to_cart",
  "search",
  "search_click",
  "search_no_results",
  "checkout_start",
];

// Fire-and-forget logger for server-side call sites (e.g. zero-result search).
// Never throws — analytics must not break the request it's observing.
export const logEventSafe = (data) => {
  const sanitized = { ...data };
  if (typeof sanitized.query === "string") {
    const query = sanitized.query.trim().slice(0, 200);
    const containsContact = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[+٠-٩۰-۹0-9][\s().-]*){8,}|(?:bearer\s+[\w.-]+|(?:password|passwd|api[_ -]?key|token|كلمه المرور)\s*[:=]\s*\S+)/iu.test(query.normalize("NFKC"));
    sanitized.query = containsContact ? undefined : query;
  }
  Event.create(sanitized).catch(() => {});
};

// Public capture endpoint — anonymous-friendly, responds fast.
export const createEvent = controllerWrapper("createEvent", async (req, res) => {
  const { type, product, query, sessionId, meta } = req.body || {};
  if (!VALID_TYPES.includes(type)) {
    return res.status(400).json({ success: false, message: "Invalid event type" });
  }
  const doc = { type };
  if (product && mongoose.Types.ObjectId.isValid(product)) doc.product = product;
  if (typeof query === "string") doc.query = query.slice(0, 200);
  if (typeof sessionId === "string") doc.sessionId = sessionId.slice(0, 100);
  /*
    `meta` is Mixed with no cap, on a public endpoint that anyone can post to.
    The body limit is 10 MB and the global limiter allows a thousand requests a
    quarter hour, so one address could store roughly nine gigabytes an hour in
    a collection that had no expiry either. Every other field here is already
    truncated; this one was not.
  */
  if (["search", "search_click", "add_to_cart"].includes(type)) {
    const searchId = meta?.searchId;
    if (typeof searchId === "string" && /^[a-f0-9-]{36}$/i.test(searchId) && doc.sessionId) {
      doc.meta = { searchId };
      if (type === "search" && Number.isInteger(meta.resultCount) && meta.resultCount >= 0 &&
          Number.isInteger(meta.latencyMs) && meta.latencyMs >= 0 && meta.latencyMs <= 120_000) {
        Object.assign(doc.meta, { resultCount: meta.resultCount, latencyMs: meta.latencyMs });
      }
    }
  } else if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    try {
      const encoded = JSON.stringify(meta);
      if (encoded.length <= 2048) doc.meta = meta;
    } catch {
      // Circular or otherwise unserialisable — drop it rather than store it.
    }
  }
  if (req.user?._id) doc.user = req.user._id;

  logEventSafe(doc);
  res.status(202).json({ success: true });
});

// Admin insights — what shoppers search for, miss, and view.
export const getInsights = controllerWrapper("getInsights", async (req, res) => {
  if (!(await reachesAllStores(req.user)) || await scopedCategoryIds(req.user)) {
    return res.status(403).json({ success: false, message: "Platform analytics access required" });
  }
  const days = Math.max(1, Math.min(Number(req.query.days) || 30, 365));
  const matureBefore = new Date(Date.now() - 30 * 60_000);
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const groupByQuery = (type) => [
    { $match: { type, createdAt: { $gte: since }, query: { $nin: [null, ""] } } },
    { $group: { _id: { $toLower: "$query" }, count: { $sum: 1 } } },
    { $sort: { count: -1 } },
    { $limit: 20 },
    { $project: { _id: 0, query: "$_id", count: 1 } },
  ];

  const [noResults, topSearches, topViewedRaw, addToCart, searchFunnel, searchClicks, volume, refinements, missingEvidence] = await Promise.all([
    Event.aggregate(groupByQuery("search_no_results")),
    Event.aggregate(groupByQuery("search")),
    Event.aggregate([
      { $match: { type: "view", createdAt: { $gte: since }, product: { $ne: null } } },
      { $group: { _id: "$product", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
      {
        $lookup: {
          from: "products",
          localField: "_id",
          foreignField: "_id",
          pipeline: [{ $project: { name: 1 } }],
          as: "product",
        },
      },
      { $unwind: { path: "$product", preserveNullAndEmptyArrays: true } },
      { $project: { _id: 0, productId: "$_id", name: "$product.name", count: 1 } },
    ]),
    Event.aggregate([
      { $match: { type: "add_to_cart", createdAt: { $gte: since } } },
      { $count: "total" },
    ]),
    Event.aggregate([
      { $match: { type: { $in: ["search", "search_click", "add_to_cart"] },
        createdAt: { $gte: since }, "meta.searchId": { $type: "string" }, sessionId: { $type: "string" } } },
      { $group: { _id: { session: "$sessionId", search: "$meta.searchId" },
        searchedAt: { $min: { $cond: [{ $eq: ["$type", "search"] }, "$createdAt", null] } },
        resultCount: { $max: "$meta.resultCount" }, latency: { $max: "$meta.latencyMs" },
        clicked: { $max: { $cond: [{ $eq: ["$type", "search_click"] }, 1, 0] } },
        added: { $max: { $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0] } } } },
      { $match: { searchedAt: { $type: "date" } } },
      { $group: { _id: null, searches: { $sum: 1 }, clicked: { $sum: "$clicked" }, converted: { $sum: "$added" },
        zeroResults: { $sum: { $cond: [{ $eq: ["$resultCount", 0] }, 1, 0] } },
        averageLatencyMs: { $avg: "$latency" },
        abandoned: { $sum: { $cond: [{ $and: [{ $lte: ["$searchedAt", matureBefore] },
          { $eq: ["$clicked", 0] }, { $eq: ["$added", 0] }] }, 1, 0] } } } },
      { $project: { _id: 0 } },
    ]),
    Event.aggregate([
      { $match: { type: "search_click", createdAt: { $gte: since }, product: { $type: "objectId" } } },
      { $group: { _id: "$product", count: { $sum: 1 } } },
      { $sort: { count: -1 } }, { $limit: 20 },
      { $lookup: { from: "products", localField: "_id", foreignField: "_id",
        pipeline: [{ $project: { name: 1, category: 1, brand: 1 } }], as: "product" } },
      { $project: { _id: 0, productId: "$_id", name: { $first: "$product.name" },
        brand: { $first: "$product.brand" }, category: { $first: "$product.category" }, count: 1 } },
    ]),
    Event.aggregate([
      { $match: { type: "search", createdAt: { $gte: since } } },
      { $facet: {
        searches: [{ $count: "total" }],
        unique: [{ $match: { query: { $type: "string", $ne: "" } } }, { $group: { _id: { $toLower: "$query" } } }, { $count: "total" }],
      } },
    ]),
    Event.aggregate([
      { $match: { type: "search", createdAt: { $gte: since }, sessionId: { $type: "string" }, query: { $type: "string", $ne: "" } } },
      { $group: { _id: "$sessionId", queries: { $addToSet: { $toLower: "$query" } } } },
      { $match: { "queries.1": { $exists: true } } },
      { $count: "sessionsWithDistinctQueries" },
    ]),
    Event.aggregate(groupByQuery("search_missing_evidence")),
  ]);

  res.status(200).json({
    success: true,
    days,
    environment: process.env.BELGMLA_DEPLOYMENT_ENV === "staging" ? "staging" : "production",
    insights: {
      searches: volume[0]?.searches[0]?.total ?? 0,
      uniqueSearchQueries: volume[0]?.unique[0]?.total ?? 0,
      sessionsWithDistinctQueries: refinements[0]?.sessionsWithDistinctQueries ?? 0,
      attributedOrders: null,
      searchFunnel: searchFunnel[0] || null,
      searchClicks,
      noResultSearches: noResults,
      missingEvidenceSearches: missingEvidence,
      topSearches,
      topViewed: topViewedRaw,
      addToCartCount: addToCart?.[0]?.total || 0,
    },
  });
});
