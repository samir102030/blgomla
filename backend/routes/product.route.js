import { compareCatalogueEvidence } from "../controllers/catalogueCompare.controller.js";
import { getCatalogueAliases, putCatalogueAlias } from "../controllers/catalogueAlias.controller.js";
import express from "express";
import {
  protectRoute,
  requirePermission,
  adminRoute,
  requireProductAccess,
} from "../middleware/auth.middleware.js";
import {
  addProductAttribute,
  addProductFeature,
  addProductReview,
  addProductToCart,
  createProduct,
  deleteProduct,
  deleteProductAttribute,
  deleteProductFeature,
  deleteProductReview,
  filterProducts,
  getAllProducts,
  getBestSellers,
  getBrandFacets,
  getStockGaps,
  getRepricePreview,
  applyReprice,
  undoReprice,
  restockEmpty,
  getCart,
  getFeaturedProducts,
  getMostRatedProducts,
  getNewestProducts,
  getProductAttributes,
  getProductById,
  getProductBySlug,
  getProductFeatures,
  getProductsByBrand,
  getProductsByCategory,
  getRelatedProducts,
  getFrequentlyBoughtTogether,
  getProductsByIds,
  getPricingInsights,
  getSaleProducts,
  getSearchSuggestions,
  getStoreProducts,
  getStorefrontProducts,
  removeFromCart,
  restoreProduct,
  getProductApprovals,
  approveProduct,
  rejectProduct,
  softDeleteProduct,
  toggleFeaturedProduct,
  toggleSaleProduct,
  scheduleSale,
  updateCart,
  updateProduct,
  updateProductAttribute,
  updateProductFeature,
  updateProductReview,
  updateProductStock,
  checkReviewEligibility,
  bulkUpdateProducts,
  suggestPrice,
  getPriceSuggestions,
  reviewPriceSuggestion,
  addCompetitorPrice,
  getCompetitorPrices,
  updateCompetitorPrice,
  deleteCompetitorPrice,
} from "../controllers/product.controller.js";
import { getSaleAudit, clearSales } from "../controllers/saleAudit.controller.js";
import { subscribeStockAlert } from "../controllers/stockAlert.controller.js";

import {
  validateCreateProduct,
  validateUpdateProduct,
  validateUpdateStock,
  validateAddReview,
  validateUpdateReview,
  validateAddFeature,
  validateUpdateFeature,
  validateAddAttribute,
  validateUpdateAttribute,
  validateGetAllProducts,
  validateFilterProducts,
} from "../validations/product.validate.js";

import { translateResponse } from "../middleware/translation.middleware.js";
import { cacheHeaders } from "../middleware/cache.middleware.js";

const router = express.Router();

// Shared CDN cache for public product listings — 60s fresh, 5min stale-while-revalidate.
// First visitor warms the cold function; subsequent visitors get instant edge-cached responses.
const publicListCache = cacheHeaders(60, 300);

// ═══════════════════════════════════════════════
// PUBLIC: Static routes MUST come before /:productId
// ═══════════════════════════════════════════════
router.get("/", publicListCache, translateResponse, validateGetAllProducts, getAllProducts);

// The same listing, for the dashboard.
//
// It has to be a separate path rather than optional auth on the public one:
// that route is cached by URL alone, so a response that varied by who asked
// would be handed to whoever asked next. This one carries no cache headers
// and requires a session, which is what lets the handler confine the results
// to the categories the account is responsible for.
router.get(
  "/manage",
  protectRoute,
  requirePermission("products.view"),
  translateResponse,
  validateGetAllProducts,
  getAllProducts,
);
router.get("/search-aliases", protectRoute, adminRoute, requirePermission("products.edit"), getCatalogueAliases);
router.put("/search-aliases", protectRoute, adminRoute, requirePermission("products.edit"), putCatalogueAlias);
router.post("/compare-evidence", compareCatalogueEvidence);
router.get("/storefront", publicListCache, translateResponse, getStorefrontProducts);
router.get("/search-suggestions", publicListCache, translateResponse, getSearchSuggestions);
// Which brands the ticked categories actually hold. Cached like the other
// public reads: it changes when the catalogue does, not between two clicks.
router.get("/brand-facets", publicListCache, getBrandFacets);

/*
  Priced products with no stock, and the button that fills them.

  Admin-only — which this comment already claimed and the guards did not
  deliver. `products.bulk` is in STORE_PERMISSIONS, because a vendor needs it
  for their own spreadsheet upload; these five endpoints are a different kind
  of thing entirely. They do not take a list of ids: `restockEmpty` runs an
  `updateMany` over every priced out-of-stock product in the shop, and
  `applyReprice` a `bulkWrite` over a whole category branch, regardless of who
  owns what. One vendor could reprice a competitor's catalogue to 1% of list,
  or undo an administrator's reprice.

  `adminRoute` on top of the permission, matching `/bulk-update` below. The
  permission stays where it is so the vendor upload keeps working.

  Static paths, so they sit above the `/:productId` routes below and are never
  swallowed by them.
*/
router.get("/audit/stock-gaps", protectRoute, adminRoute, requirePermission("products.bulk"), getStockGaps);
router.post("/audit/restock", protectRoute, adminRoute, requirePermission("products.bulk"), restockEmpty);
router.get("/audit/reprice", protectRoute, adminRoute, requirePermission("products.bulk"), getRepricePreview);
router.post("/audit/reprice", protectRoute, adminRoute, requirePermission("products.bulk"), applyReprice);
router.post("/audit/reprice/undo", protectRoute, adminRoute, requirePermission("products.bulk"), undoReprice);
router.get("/featured", publicListCache, translateResponse, getFeaturedProducts);
router.get("/newest", publicListCache, translateResponse, getNewestProducts);
router.get("/bestSellers", publicListCache, translateResponse, getBestSellers);
router.get("/mostRated", publicListCache, translateResponse, getMostRatedProducts);
router.post("/by-ids", translateResponse, getProductsByIds);
router.get("/saleProducts", publicListCache, translateResponse, getSaleProducts);
router.get("/filter", translateResponse, validateFilterProducts, filterProducts);
router.get("/category/:categoryId", translateResponse, getProductsByCategory);
router.get("/brand/:brandId", translateResponse, getProductsByBrand);
router.get("/store/:storeId", translateResponse, getStoreProducts);
router.get("/slug/:slug", translateResponse, getProductBySlug);

// ═══════════════════════════════════════════════
// CART (authenticated)
// ═══════════════════════════════════════════════
router.post("/cart", protectRoute, addProductToCart);
router.get("/cart", translateResponse, protectRoute, getCart);
router.put("/cart/:productId", protectRoute, updateCart);
router.delete("/cart/:productId", protectRoute, removeFromCart);

// ═══════════════════════════════════════════════
// ADMIN / STORE: Product management
// ═══════════════════════════════════════════════
// `storeRoute` is literally role === "store", so admins and even super_admins
// were refused with "Access denied" — on the one route in this block whose own
// heading says ADMIN / STORE. createProduct has always branched on
// `req.user.role === "store"` to decide whether a product needs approval, so
// it was written for both; only the gate disagreed. This now matches every
// sibling route below: a permission check rather than a role check.
router.post("/", protectRoute, requirePermission("products.create"), validateCreateProduct, createProduct);
router.put("/bulk-update", protectRoute, adminRoute, bulkUpdateProducts);

/* What the shop is discounting, and switching it off.

   Registered above "/:productId" so "sales" is not read as a product id. */
router.get("/sales/audit", protectRoute, adminRoute, getSaleAudit);
router.post("/sales/clear", protectRoute, adminRoute, clearSales);
router.get("/approvals", protectRoute, requirePermission("products.approve"), getProductApprovals);
router.get("/pricing-insights", protectRoute, requirePermission("products.view"), getPricingInsights);
router.post("/:productId/approve", protectRoute, requirePermission("products.approve"), approveProduct);
router.post("/:productId/reject", protectRoute, requirePermission("products.approve"), rejectProduct);
router.put("/:productId", protectRoute, requirePermission("products.edit"), requireProductAccess, validateUpdateProduct, updateProduct);
router.put("/sale/:productId", protectRoute, requirePermission("products.sale"), requireProductAccess, toggleSaleProduct);
router.put("/sale-schedule/:productId", protectRoute, requirePermission("products.sale"), requireProductAccess, scheduleSale);
router.put("/featured/:productId", protectRoute, requirePermission("products.feature"), requireProductAccess, toggleFeaturedProduct);
router.put("/stock/:productId", protectRoute, requirePermission("products.stock"), requireProductAccess, validateUpdateStock, updateProductStock);
router.delete("/delete/:productId", protectRoute, requirePermission("products.delete"), requireProductAccess, softDeleteProduct);
router.put("/restore/:productId", protectRoute, requirePermission("products.delete"), requireProductAccess, restoreProduct);
router.delete("/:productId", protectRoute, requirePermission("products.delete"), requireProductAccess, deleteProduct);

// ═══════════════════════════════════════════════
// REVIEWS
// ═══════════════════════════════════════════════
router.get("/:productId/reviews/eligibility", protectRoute, checkReviewEligibility);
router.post("/:productId/reviews", protectRoute, validateAddReview, addProductReview);
router.put("/:productId/reviews/:reviewId", protectRoute, validateUpdateReview, updateProductReview);
router.delete("/:productId/reviews/:reviewId", protectRoute, deleteProductReview);

// ═══════════════════════════════════════════════
// RELATED PRODUCTS (you may also like)
// ═══════════════════════════════════════════════
router.get("/:productId/related", publicListCache, translateResponse, getRelatedProducts);
router.get("/:productId/frequently-bought-together", publicListCache, translateResponse, getFrequentlyBoughtTogether);
router.post("/:productId/notify", subscribeStockAlert);

// ═══════════════════════════════════════════════
// FEATURES & ATTRIBUTES
// ═══════════════════════════════════════════════
router.get("/:productId/features", getProductFeatures);
router.post("/:productId/features", protectRoute, requirePermission("products.edit"), requireProductAccess, validateAddFeature, addProductFeature);
router.put("/:productId/features", protectRoute, requirePermission("products.edit"), requireProductAccess, validateUpdateFeature, updateProductFeature);
router.delete("/:productId/features/:featureId", protectRoute, requirePermission("products.edit"), requireProductAccess, deleteProductFeature);

router.get("/:productId/attributes", getProductAttributes);
router.post("/:productId/attributes", protectRoute, requirePermission("products.edit"), requireProductAccess, validateAddAttribute, addProductAttribute);
router.put("/:productId/attributes/:attributeId", protectRoute, requirePermission("products.edit"), requireProductAccess, validateUpdateAttribute, updateProductAttribute);
router.delete("/:productId/attributes/:attributeId", protectRoute, requirePermission("products.edit"), requireProductAccess, deleteProductAttribute);

// ═══════════════════════════════════════════════
// PRICE SUGGESTIONS
// ═══════════════════════════════════════════════
router.post("/:productId/suggest-price", suggestPrice);
router.get("/:productId/price-suggestions", protectRoute, requirePermission("products.view"), requireProductAccess, getPriceSuggestions);
router.put("/:productId/price-suggestions/:suggestionId", protectRoute, requirePermission("products.approve"), requireProductAccess, reviewPriceSuggestion);

// ═══════════════════════════════════════════════
// COMPETITOR PRICES
// ═══════════════════════════════════════════════
router.get("/:productId/competitor-prices", getCompetitorPrices);
router.post("/:productId/competitor-prices", protectRoute, requirePermission("products.edit"), requireProductAccess, addCompetitorPrice);
router.put("/:productId/competitor-prices/:competitorId", protectRoute, requirePermission("products.edit"), requireProductAccess, updateCompetitorPrice);
router.delete("/:productId/competitor-prices/:competitorId", protectRoute, requirePermission("products.edit"), requireProductAccess, deleteCompetitorPrice);

// ═══════════════════════════════════════════════
// SINGLE PRODUCT (must be LAST)
// ═══════════════════════════════════════════════
router.get("/:productId", translateResponse, getProductById);

export default router;
