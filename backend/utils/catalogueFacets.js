import Product from "../models/product.model.js";

const countsBy = field => [
  { $group: { _id: `$${field}`, count: { $sum: 1 } } },
  { $match: { _id: { $ne: null } } },
  { $sort: { count: -1, _id: 1 } },
];

// The match can be expensive for Arabic and technical catalogue expressions.
// Share its result across bounded group operations. The potentially large
// relevance sort and pagination remain a separate allowDiskUse query.
export async function catalogueFacets(filter) {
  const [summary] = await Product.aggregate([
    { $match: filter },
    { $project: { _id: 0, brand: 1, category: 1, price: 1 } },
    { $facet: {
      brands: countsBy("brand"),
      categories: countsBy("category"),
      totals: [{ $group: { _id: null, total: { $sum: 1 }, min: { $min: "$price" }, max: { $max: "$price" } } }],
    } },
  ]);
  const range = summary?.totals?.[0];
  return {
    total: range?.total ?? 0,
    facets: {
      brands: summary?.brands ?? [],
      categories: summary?.categories ?? [],
      priceRange: range ? { _id: null, min: range.min, max: range.max } : { min: 0, max: 0 },
    },
  };
}
