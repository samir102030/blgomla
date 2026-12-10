import Product from "../models/product.model.js";
import Category from "../models/category.model.js";
import Collection from "../models/collection.model.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { isSellable } from "../utils/sellableCollection.js";

// Single aggregation that pulls `brand`/`category`/`store` inline. Replaces
// three sequential `.populate()` calls — saves ~2 round-trips per section.
const LIST_PROJECTION = {
  reviews: 0,
  reviewRequests: 0,
  suggestedPrices: 0,
  competitorPrices: 0,
  bulkPricing: 0,
};

const CARD_PROJECTION = {
  name: 1, nameAr: 1, slug: 1, price: 1, saleActive: 1, salePercentage: 1,
  stock: 1, soldCount: 1, rating: 1, featured: 1, brand: 1, category: 1, store: 1,
  images: { $slice: [{ $ifNull: ["$images", []] }, 1] },
  description: { $substrCP: [{ $ifNull: ["$description", ""] }, 0, 180] },
  descriptionAr: { $substrCP: [{ $ifNull: ["$descriptionAr", ""] }, 0, 180] },
};

const productListPipeline = (filter, sort, limit, compact) => [
  // Every rail on the home page runs through here. The student shelf is a
  // different catalogue sold to a different audience, and the schema's find
  // hook cannot reach an aggregation, so it is excluded at the one point they
  // all share rather than in each of the five below.
  { $match: { audience: { $ne: "electronics" }, approvalStatus: "approved", ...filter } },
  { $sort: sort },
  { $limit: limit },
  { $project: compact ? CARD_PROJECTION : LIST_PROJECTION },
  {
    $lookup: {
      from: "brands",
      localField: "brand",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, nameAr: 1, slug: 1, logo: 1 } }],
      as: "brand",
    },
  },
  { $unwind: { path: "$brand", preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: "categories",
      localField: "category",
      foreignField: "_id",
      pipeline: [{ $project: { name: 1, nameAr: 1, slug: 1 } }],
      as: "category",
    },
  },
  { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: "stores",
      localField: "store",
      foreignField: "_id",
      pipeline: [{ $project: { storeName: 1, logo: 1 } }],
      as: "store",
    },
  },
  { $unwind: { path: "$store", preserveNullAndEmptyArrays: true } },
];

const queries = {
  products: (compact) =>
    Product.aggregate(
      productListPipeline(
        { isActive: true, deleted: false, approvalStatus: "approved" },
        { createdAt: -1 },
        12,
        compact
      )
    ),

  saleProducts: (compact) =>
    Product.aggregate(
      productListPipeline(
        { saleActive: true, isActive: true, deleted: false },
        { createdAt: -1 },
        20,
        compact
      )
    ),

  newestProducts: (compact) =>
    Product.aggregate(
      productListPipeline(
        { isActive: true, deleted: false },
        { createdAt: -1 },
        10,
        compact
      )
    ),

  bestSellers: (compact) =>
    Product.aggregate(
      productListPipeline(
        { isActive: true, deleted: false },
        { soldCount: -1 },
        12,
        compact
      )
    ),

  topRated: (compact) =>
    Product.aggregate(
      productListPipeline(
        { isActive: true, deleted: false },
        { rating: -1 },
        12,
        compact
      )
    ),

  categories: async () => {
    // Categories + per-category counts in one round-trip via $lookup.
    const cats = await Category.aggregate([
      { $match: { deleted: { $ne: true } } },
      { $sort: { sortOrder: 1, name: 1 } },
      {
        $lookup: {
          from: "categories",
          localField: "parentCategory",
          foreignField: "_id",
          pipeline: [{ $project: { name: 1, nameAr: 1, slug: 1 } }],
          as: "parentCategory",
        },
      },
      { $unwind: { path: "$parentCategory", preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: "categories",
          localField: "subCategories",
          foreignField: "_id",
          pipeline: [{ $project: { name: 1, nameAr: 1, slug: 1 } }],
          as: "subCategories",
        },
      },
      {
        $lookup: {
          from: "products",
          let: { catId: "$_id" },
          pipeline: [
            { $match: { $expr: { $eq: ["$category", "$$catId"] }, deleted: { $ne: true } } },
            { $count: "n" },
          ],
          as: "_counts",
        },
      },
      {
        $addFields: {
          productCount: { $ifNull: [{ $arrayElemAt: ["$_counts.n", 0] }, 0] },
        },
      },
      { $project: { _counts: 0 } },
    ]);
    return cats;
  },

  /*
    Bundles whose products still exist.

    This query is the home page's own, separate from the one behind
    /api/collections, and it went on serving all four broken bundles after that
    one stopped. The home page showed them while "View All Bundles" led to a
    page that correctly showed none — the shop disagreeing with itself, with the
    half that looked fine being the wrong half.
  */
  collections: async () =>
    (
      await Collection.find({ isActive: true })
        .populate("items.product")
        .sort({ createdAt: -1 })
        .lean()
    ).filter(isSellable),
};

export const getHomeFeed = controllerWrapper("getHomeFeed", async (req, res) => {
  const keys = Object.keys(queries);
  const settled = await Promise.allSettled(keys.map((k) => queries[k](req.query.compact === "1")));

  const data = {};
  const errors = {};
  settled.forEach((r, i) => {
    if (r.status === "fulfilled") {
      data[keys[i]] = r.value;
    } else {
      data[keys[i]] = [];
      errors[keys[i]] = r.reason?.message || "failed";
    }
  });

  res.status(200).json({
    success: true,
    data,
    ...(Object.keys(errors).length ? { partial: errors } : {}),
  });
});
