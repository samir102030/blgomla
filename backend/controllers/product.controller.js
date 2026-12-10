import { catalogueAliasPlan } from "./catalogueAlias.controller.js";
import { knowledgeEnabled, KNOWLEDGE_COLLECTION } from "../utils/catalogueKnowledge.js";
import { catalogueComponentQuery, catalogueDiscovery } from "../utils/catalogueDiscovery.js";
import { findCatalogueTitles, findModelTitlePrefix, findTitlePrefixes } from "../utils/catalogueTitleIndex.js";
import { deviceExclusion } from "../utils/catalogueProductType.js";
import { classifyCatalogueCandidates, parseTechnicalFilter, partialIdentityIds, rankBilingualTitle, understandCatalogueV3, v3SearchPlan } from "../utils/catalogueV3.js";
import { advancedSearchEnabled, exactCatalogueIds, exactIdentifier } from "../utils/catalogueIdentity.js";
import { understoodSearchPlan, understandCatalogueQuery } from "../utils/catalogueUnderstanding.js";
import { catalogueFacets } from "../utils/catalogueFacets.js";
import { catalogueTiming } from "../utils/catalogueTiming.js";
import { indexedCandidates, mergeIndexedCatalogue } from "../utils/catalogueIndex.js";
import Product from "../models/product.model.js";
import { catalogueRank, catalogueSearch, productSearchClauses } from "../utils/catalogueSearch.js";
import {
  ANY_AUDIENCE,
  HIDE_ELECTRONICS,
  isElectronicsCategory,
} from "../utils/electronicsVisibility.js";
import { scopedCategoryIds } from "../utils/categoryScope.js";
import { reachesAllStores } from "../utils/permissions.js";
import { controllerWrapper } from "../utils/wrappers.js";
import { paginateQuery } from "../utils/pagination.js";
import { paginateProducts } from "../utils/productPagination.js";
import User from "../models/user.model.js";
import Store from "../models/store.model.js";
import Brand from "../models/brand.model.js";
import Category from "../models/category.model.js";
import PriceSnapshot from "../models/priceSnapshot.model.js";
import Notification from "../models/notification.model.js";
import BrandRequest from "../models/brandRequest.model.js";
import CategoryRequest from "../models/categoryRequest.model.js";
import Order from "../models/order.model.js";
import { productUnitPrice } from "../utils/collectionPricing.js";
import { logEventSafe } from "./event.controller.js";
import { logAudit, diff } from "../utils/audit.js";
import { categoryFilterValue, pooledCategoryIds } from "../utils/categoryTree.js";
import mongoose from "mongoose";
import { resolveProductStore } from "../utils/houseStore.js";

const SEARCH_VOCAB_TTL_MS = 5 * 60 * 1000;
let searchVocabulary = { expiresAt: 0, pending: null };

const loadSearchVocabulary = async () => {
  if (searchVocabulary.expiresAt > Date.now()) return searchVocabulary.pending;
  const pending = Promise.all([
    Category.find({ deleted: { $ne: true } }).select("_id name nameAr").lean(),
    Brand.find({ isActive: true, deleted: { $ne: true } }).select("_id name nameAr").lean(),
  ]);
  searchVocabulary = { expiresAt: Date.now() + SEARCH_VOCAB_TTL_MS, pending };
  try {
    return await pending;
  } catch (error) {
    if (searchVocabulary.pending === pending) searchVocabulary.expiresAt = 0;
    throw error;
  }
};

const buildSearchFilter = async (raw, { managed = false, hybrid = false, timing } = {}) => {
  const intentDone = timing?.start("intent");
  const search = catalogueSearch(raw);
  intentDone?.();
  if (!search.tokens.length && search.maxPrice === undefined) return null;
  const vocabularyDone = timing?.start("vocabulary");
  const [departments, brands] = search.tokens.length ? await loadSearchVocabulary() : [];
  vocabularyDone?.();
  const filtersDone = timing?.start("match_plan");
  let clauses = productSearchClauses(search, departments, brands, { includeDescription: managed });
  if (managed && /^[a-f\d]{24}$/i.test(String(raw).trim())) {
    clauses = [{ $or: [{ _id: new mongoose.Types.ObjectId(String(raw).trim()) }, { $and: clauses }] }];
  }
  filtersDone?.();
  const candidates = hybrid ? await indexedCandidates(raw, search, [departments, brands], timing) : [];
  const rankingDone = timing?.start("rank_plan");
  const lexicalRank = catalogueRank(search);
  const rank = !managed && knowledgeEnabled() ? rankBilingualTitle(raw, lexicalRank) : lexicalRank;
  const plan = { ...mergeIndexedCatalogue(clauses, rank, candidates), maxPrice: search.maxPrice };
  rankingDone?.();
  return plan;
};

const publicSearchScope = (deleted) => ({
  isActive: true, deleted, approvalStatus: "approved", audience: ANY_AUDIENCE,
});

const advancedPublicPlan = async (raw, deleted, { autocomplete = false, timing } = {}) => {
  if (!raw || !advancedSearchEnabled()) return null;
  const v5 = process.env.CATALOGUE_SEARCH_V5 === "true";
  const v6 = process.env.CATALOGUE_SEARCH_V6 === "true";
  const identifier = exactIdentifier(raw);
  if (identifier) {
    const done = timing?.start("mongo_identity");
    let ids = await exactCatalogueIds(Product, identifier, publicSearchScope(deleted));
    if (!ids.length && knowledgeEnabled() && identifier.type !== "sku") {
      ids = await partialIdentityIds(Product, identifier.token, publicSearchScope(deleted), { exact: true });
    }
    done?.();
    if (ids?.length || (identifier.type && ids)) {
      return { clauses: [{ _id: { $in: ids } }], rank: null, exact: identifier.type ?? "identifier" };
    }
  }
  if (autocomplete) {
    const ids = knowledgeEnabled() ? await partialIdentityIds(Product, raw, publicSearchScope(deleted)) : [];
    if (ids.length) return { clauses: [{ _id: { $in: ids } }], rank: null };
    if (v5) {
      const started = timing?.start("mongo_prefix");
      const prefix = await findTitlePrefixes(Product, KNOWLEDGE_COLLECTION, raw, publicSearchScope(deleted));
      started?.();
      return { clauses: [{ _id: { $in: prefix } }], rank: null };
    }
    return null;
  }
  const v3 = knowledgeEnabled();
  const v4 = process.env.CATALOGUE_SEARCH_V4 === "true";
  if (v4) {
    const started = timing?.start("mongo_title");
    if (v5) {
      const label = String(raw).trim();
      const literal = await Product.find({
        ...publicSearchScope(deleted), $or: [{ name: label }, { nameAr: label }],
      }).select("_id").limit(61).lean();
      if (literal.length && literal.length <= 60) {
        started?.();
        return { clauses: [{ _id: { $in: literal.map(row => row._id) } }], rank: null, exact: "title" };
      }
    }
    const titles = await findCatalogueTitles(Product, KNOWLEDGE_COLLECTION, raw, publicSearchScope(deleted));
    started?.();
    if (titles.length) return { clauses: [{ _id: { $in: titles } }], rank: null, exact: "title" };
    if (v5 && !/(?:^|\s)(?:عايز|محتاج|عاوز|i need|i want|compatible with|متوافق)(?:\s|$)/iu.test(raw)) {
      const startTypo = timing?.start("mongo_typo");
      const scope = publicSearchScope(deleted);
      let corrected = await findCatalogueTitles(Product, KNOWLEDGE_COLLECTION, raw, scope, { fuzzy: true });
      if (v6 && !corrected.length) corrected = await findModelTitlePrefix(Product, KNOWLEDGE_COLLECTION, raw, scope);
      startTypo?.();
      if (corrected.length) return { clauses: [{ _id: { $in: corrected } }], rank: null, exact: "spelling" };
    }
  }
  const technicalModel = v4 && /\d\s*(?:poe|ports?|mp|gb|watts?|ميجا|وات|منافذ)/iu.test(raw)
    ? String(raw).match(/\b[a-z]{2,12}-[a-z0-9][a-z0-9./-]*\d[a-z0-9./-]*\b/i)?.[0]
    : undefined;
  const understood = v3 ? understandCatalogueV3(technicalModel ? `عايز ${raw}` : raw) : understandCatalogueQuery(raw);
  if (understood?.responseOnly) return v3SearchPlan(understood);
  if (v6 && /(?:لابتوب|لاب توب|laptop|notebook)/iu.test(raw)
      && /(?:مناسب\s+لل(?:جيمز|جيمينج|ألعاب|العاب)|يشغ[ّ]?ل\s+(?:فيفا|fifa|ألعاب|العاب)|suitable for gaming|laptop\s+(?:to play|that can run))/iu.test(raw)) {
    // The catalogue has no verified game-to-hardware requirements to compare
    // against. The gaming category alone does not establish suitability.
    return {
      clauses: [{ _id: { $in: [] } }], rank: null,
      understood: { intent: "suitability", category: "laptop" },
      clarification: "gamingEvidence",
    };
  }
  if (v4) {
    const [categories] = await loadSearchVocabulary();
    const discovery = v5 && catalogueDiscovery(raw, categories);
    if (discovery && !understood?.compatibility) return discovery;
    if (!understood?.compatibility && !Object.keys(understood?.specs ?? {}).length) {
      const discovery = catalogueDiscovery(raw, categories) ?? catalogueComponentQuery(raw, categories);
      if (discovery) return discovery;
    }
    if (!understood) {
      const explicit = /(?:^|\s)(?:model|موديل)\s+([a-z0-9][a-z0-9./-]{1,70})(?=\s|$)/i.exec(String(raw));
      if (explicit || /compatible with|يتوافق مع/i.test(raw)) {
        return {
          clauses: [{ _id: { $in: [] } }], rank: null, understood: { intent: explicit ? "specifications" : "compatibility" },
          clarification: explicit ? "verifiedSpecs" : "targetModel",
        };
      }
      const corrected = v5 ? [] : await findCatalogueTitles(Product, KNOWLEDGE_COLLECTION, raw, publicSearchScope(deleted), { fuzzy: true });
      if (corrected.length === 1) return { clauses: [{ _id: corrected[0] }], rank: null, exact: "spelling" };
    }
  }
  if (!understood) return v3 ? catalogueAliasPlan(raw) : null;
  if (!understood.compatibility) {
    const text = String(raw).trim();
    const fullTitle = !Object.keys(understood.specs).length || text.split(/\s+/u).length >= 7
      ? text : null;
    const referencePattern = !understood.usage ? catalogueSearch(raw).referenceExact : null;
    const reference = referencePattern && (!Object.keys(understood.specs).length || text.split(/\s+/u).length >= 7)
      ? referencePattern : null;
    if (reference || fullTitle && !understood.usage && /^[^؟?]+$/u.test(fullTitle)) {
      const exact = await Product.find({
        ...publicSearchScope(deleted), $or: [
          ...(fullTitle ? [{ name: fullTitle }, { nameAr: fullTitle }] : []),
          ...(reference ? [{ name: reference }, { nameAr: reference }, { sku: reference }] : []),
        ],
      }).select("_id").lean();
      if (exact.length) return {
        clauses: [{ _id: { $in: exact.map(item => item._id) } },
          ...(understood.available ? [{ stock: { $gte: understood.quantity ?? 1 } }] : [])],
        rank: null, exact: "reference",
      };
    }
  }
  const vocabulary = await loadSearchVocabulary();
  if (v5 && understood.category === "laptop" && /للجيمز|للجيمينج|\bgaming laptop\b/iu.test(raw)) {
    understood.categories = ["Gaming Laptops", "Used Laptops"];
    understood.preferredCategory = "Gaming Laptops";
  }
  const plan = v3 ? v3SearchPlan(understood, ...vocabulary) : understoodSearchPlan(understood, ...vocabulary);
  if (technicalModel && plan.knowledge && !understood.compatibility) {
    const identifier = exactIdentifier(`model ${technicalModel}`);
    const scope = publicSearchScope(deleted);
    const exact = identifier ? await exactCatalogueIds(Product, identifier, scope) : [];
    const reviewed = await partialIdentityIds(Product, technicalModel, scope, { exact: true });
    if (v5 && understood.model && exactIdentifier(`model ${understood.model}`)?.key === identifier?.key) {
      plan.clauses = plan.clauses.filter(clause => !Object.hasOwn(clause, "searchModels"));
    }
    plan.clauses.push({ _id: { $in: [...exact, ...reviewed] } });
  }
  return plan;
};

const normalizeBulkPricing = (bulkPricing = []) => {
  if (!Array.isArray(bulkPricing)) return [];
  const cleaned = bulkPricing
    .map((rule) => ({
      minQty: Number(rule?.minQty),
      unitPrice: Number(rule?.unitPrice),
    }))
    .filter(
      (rule) =>
        Number.isFinite(rule.minQty) &&
        Number.isFinite(rule.unitPrice) &&
        rule.minQty >= 1 &&
        rule.unitPrice > 0
    );

  const uniqueByMinQty = new Map();
  for (const rule of cleaned) {
    uniqueByMinQty.set(rule.minQty, rule);
  }

  return Array.from(uniqueByMinQty.values()).sort(
    (a, b) => a.minQty - b.minQty
  );
};

// Create Product
export const createProduct = controllerWrapper(
  "createProduct",
  async (req, res) => {
    const { newBrand, newCategory, bulkPricing, ...productData } = req.body;
    if (bulkPricing !== undefined) {
      productData.bulkPricing = normalizeBulkPricing(bulkPricing);
    }
    const product = new Product(productData);
    product.createdBy = req.user._id;

    // Every order belongs to one store, so every product has to. Left
    // unset — which is what happened to the entire imported catalogue —
    // the item is unsellable and checkout can only say it cannot work out
    // which store the order is for.
    product.store = await resolveProductStore(req.user, productData.store);

    if (req.user.role === "store") {
      product.approvalStatus = "pending";
      product.isActive = false;
    } else {
      product.approvalStatus = "approved";
      product.isActive = true;
      product.approvedBy = req.user._id;
      product.approvedAt = new Date();
    }

    let hasPendingRequests = false;
    const userId = req.user._id;

    // Handle new brand request
    if (newBrand && newBrand.name) {
      const brandRequest = new BrandRequest({
        name: newBrand.name,
        description: newBrand.description,
        requestedBy: userId,
        store: productData.store,
        product: product._id,
        status: "pending",
      });
      await brandRequest.save();

      product.pendingBrandRequest = brandRequest._id;
      hasPendingRequests = true;

      // Notify all admin users
      const admins = await User.find({
        role: { $in: ["admin", "super_admin"] },
      });
      for (const admin of admins) {
        await Notification.create({
          user: admin._id,
          title: "New Brand Request",
          message: `Vendor requested to create a new brand: "${newBrand.name}" for product "${product.name}"`,
          type: "brand_request",
        });
      }
    }

    // Handle new category request
    if (newCategory && newCategory.name) {
      const categoryRequest = new CategoryRequest({
        name: newCategory.name,
        description: newCategory.description,
        requestedBy: userId,
        store: productData.store,
        product: product._id,
        status: "pending",
      });
      await categoryRequest.save();

      product.pendingCategoryRequest = categoryRequest._id;
      hasPendingRequests = true;

      // Notify all admin users
      const admins = await User.find({
        role: { $in: ["admin", "super_admin"] },
      });
      for (const admin of admins) {
        await Notification.create({
          user: admin._id,
          title: "New Category Request",
          message: `Vendor requested to create a new category: "${newCategory.name}" for product "${product.name}"`,
          type: "category_request",
        });
      }
    }

    // Set product status based on pending requests
    product.hasPendingRequests = hasPendingRequests;
    if (hasPendingRequests) {
      product.isActive = false; // Product won't be published until approved
    }

    await product.save();

    // Create notification for store owner
    const store = await mongoose
      .model("Store")
      .findById(product.store)
      .populate("owner");
    if (store && store.owner) {
      const message = hasPendingRequests
        ? `Your product "${product.name}" has been created and is pending admin approval for new brand/category`
        : `Your product "${product.name}" has been added successfully`;

      await Notification.create({
        user: store.owner._id,
        title: "New Product Added",
        message,
        type: "product",
      });
    }

    logAudit(req, "product.created", "product", product._id, {
      name: product.name,
      approvalStatus: product.approvalStatus,
    }, { category: "admin" });

    res.status(201).json({ success: true, product });
  }
);

// Get All Products (with optional filters/search)
export const getAllProducts = controllerWrapper(
  "getAllProducts",
  async (req, res) => {
    const { page = 1, limit = 20, search, ...filters } = req.query;
    const filter = {};
    let searchPlan = await buildSearchFilter(search, { managed: Boolean(req.user) });
    if (searchPlan?.clauses.length) filter.$and = [...searchPlan.clauses];
    // Searching by name reaches the unpublished section; browsing does not.
    if (searchPlan) filter.audience = ANY_AUDIENCE;

    // Ask for one side of the shop and get exactly that.
    //
    // The dashboard uses this: its general product list is about the general
    // catalogue, and the electronics section has a page of its own. Without it
    // the two are one list of twelve thousand rows that nobody can work in.
    // Set last, so it beats the search clause above rather than the other way
    // round — a search inside one section stays inside it.
    //
    // `audienceAsked` carries that intent past the two clauses further down
    // that also write `audience`. Both used to overwrite this one because they
    // run later, which put the electronics catalogue back into the general
    // list every time — the exact thing this block exists to prevent.
    const audienceAsked =
      filters.audience === "public" || filters.audience === "electronics";
    if (filters.audience === "public") filter.audience = { $ne: "electronics" };
    else if (filters.audience === "electronics") filter.audience = "electronics";
    // Ids arrive as strings and this listing runs through an aggregation,
    // which does not cast them the way a schema-backed find() does. Left as
    // strings they match nothing at all — quietly, with a 200 and an empty
    // page — which is what ?categoryId= had been doing to every caller.
    const asId = (value) =>
      mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(String(value)) : value;

    // A category means the branch under it, not the products filed on the
    // category itself. Roots hold almost nothing directly — every product
    // hangs off a leaf — so an exact match turned "show me Electronics" into
    // an empty page, which is what the person put in charge of Electronics
    // saw when they picked their own section. The storefront listing has
    // expanded the branch all along; this one never did.
    if (filters.categoryId) {
      const branch = await categoryFilterValue(filters.categoryId);
      filter.category = branch?.$in ? { $in: branch.$in.map(asId) } : asId(branch);
    }

    // A scoped account is shown its own part of the catalogue and no more.
    // Applied last so it narrows whatever was asked for rather than being
    // narrowed by it — a category filter naming somebody else's branch ends
    // up matching nothing, which is the correct answer.
    // A signed-in caller here is the dashboard — the public listing has no
    // session — and staff manage every section of the shop, including the one
    // the storefront keeps out of its own listings.
    //
    // Only where the caller did not name a side, though. `/manage` always has
    // a session, so an unconditional assignment here silently cancelled every
    // `?audience=` the dashboard sent.
    if (req.user && !audienceAsked) filter.audience = ANY_AUDIENCE;

    const allowedIds = await scopedCategoryIds(req.user);
    if (allowedIds) {
      // Whatever was asked for, kept only where it overlaps the branch this
      // account owns. Reading `filter.category` has to cope with both shapes
      // the line above can leave behind — one id, or the $in of a branch.
      const asked = filter.category
        ? (filter.category.$in || [filter.category]).map(String)
        : null;
      const kept = asked
        ? asked.filter((id) => allowedIds.has(id))
        : [...allowedIds];
      filter.category = { $in: kept.map(asId) };
    }
    // Choosing a category inside the branch is the other way in. Without this
    // the category page renders its own products as an empty list. Same
    // exception as above: it opens the section for a caller that said nothing
    // about audience, and stands aside for one that did.
    if (!audienceAsked && (await isElectronicsCategory(filters.categoryId))) {
      filter.audience = ANY_AUDIENCE;
    }
    if (filters.brandId) filter.brand = asId(filters.brandId);
    if (filters.storeId) filter.store = asId(filters.storeId);

    /*
      A vendor's dashboard listing is their own store's, whatever `storeId`
      says.

      `/products/manage` is gated on `products.view`, which the Store role
      holds — that is how a vendor lists their own products. But `storeId`
      came straight off the query string and nothing asked whose store it
      named, so any vendor could pass a competitor's id and be handed that
      store's catalogue in dashboard view: unpublished products, submissions
      still awaiting approval, soft-deleted rows, prices and stock. With no
      `storeId` at all they got every product in the shop, from every store,
      in every state.

      Forced after the query filters, for the same reason the visibility gate
      below is: this is not a default the caller may override. Platform staff
      are unaffected — `reachesAllStores` is what separates them — and a
      vendor with no store matches an empty `$in`, which is nothing, rather
      than everything.
    */
    if (req.user && !(await reachesAllStores(req.user))) {
      const ownStores = await Store.find({ owner: req.user._id })
        .select("_id")
        .lean();
      const ownIds = ownStores.map((store) => store._id);
      filter.store =
        ownIds.length === 1 ? ownIds[0] : { $in: ownIds };
    }
    // Booleans arrive as the strings "true"/"false" via query params; coerce
    // so Mongo matches the actual Boolean field type.
    const toBool = (v) => (v === true || v === "true");
    if (filters.isActive !== undefined) filter.isActive = toBool(filters.isActive);
    if (filters.featured !== undefined) filter.featured = toBool(filters.featured);
    if (filters.saleActive !== undefined) filter.saleActive = toBool(filters.saleActive);
    if (filters.deleted !== undefined) filter.deleted = toBool(filters.deleted);
    if (filters.approvalStatus) filter.approvalStatus = filters.approvalStatus;
    if (req.user && filters.hasPendingRequests === "true") filter.hasPendingRequests = true;
    if (req.user && filters.dataQuality) {
      const qualityChecks = {
        arabic: { nameAr: { $in: [null, "", /^\s+$/] } },
        english: { name: { $in: [null, "", /^\s+$/] } },
        brand: { brand: null },
        category: { category: null },
        description: { description: { $in: [null, "", /^\s+$/] } },
        image: { "images.0.url": { $in: [null, ""] } },
        specifications: { "attributes.0": { $exists: false } },
        price: { price: { $in: [null, 0] } },
      };
      if (typeof filters.dataQuality !== "string" || !Object.hasOwn(qualityChecks, filters.dataQuality)) {
        return res.status(400).json({ success: false, message: "Invalid data-quality filter" });
      }
      (filter.$and ??= []).push(qualityChecks[filters.dataQuality]);
    }
    const identifier = search && knowledgeEnabled() ? exactIdentifier(search) : null;
    if (identifier) {
      const { $and: lexical = [], ...scope } = filter;
      const searchClauseCount = searchPlan?.clauses.length ?? 0;
      const preserved = lexical.slice(searchClauseCount);
      if (!req.user) Object.assign(scope, publicSearchScope(false));
      const ids = await exactCatalogueIds(Product, identifier, { ...scope, $and: preserved });
      if (ids.length || identifier.type) {
        searchPlan = { clauses: [{ _id: { $in: ids } }], rank: null };
        filter.$and = [...searchPlan.clauses, ...preserved];
      }
    }
    if (filters.minPrice || filters.maxPrice || searchPlan?.maxPrice !== undefined) {
      filter.price = {};
      if (filters.minPrice) filter.price.$gte = Number(filters.minPrice);
      if (filters.maxPrice) filter.price.$lte = Number(filters.maxPrice);
      if (searchPlan?.maxPrice !== undefined) {
        filter.price.$gt = 0;
        filter.price.$lte = Math.min(filter.price.$lte ?? Infinity, searchPlan.maxPrice);
      }
    }

    /*
      A shopper sees what is for sale, and cannot ask for anything else.

      `isActive`, `deleted` and `approvalStatus` are all readable from the
      query string above, and this handler serves the public listing at
      `GET /api/products` as well as the dashboard's `/manage`. So
      `?deleted=true` listed the archive, `?approvalStatus=pending` listed
      every vendor's product still awaiting review, and both answers were
      cached at the edge for five minutes for whoever asked next.

      Forced after the filters rather than defaulted before them, because a
      default is something the caller can override and this is not. The
      dashboard is unaffected: `/manage` is the only route here with
      `protectRoute`, so `req.user` is exactly the signal for "this is staff".
    */
    if (!req.user) {
      filter.isActive = true;
      filter.deleted = { $ne: true };
      filter.approvalStatus = "approved";
    }

    const result = await paginateProducts({
      filter,
      rank: searchPlan?.rank,
      sort: searchPlan ? { soldCount: -1, rating: -1, _id: 1 } : { createdAt: -1 },
      page,
      limit,
    });
    // Capture demand we couldn't satisfy — gold for stocking decisions.
    if (search && result.total === 0) {
      logEventSafe({ type: "search_no_results", query: String(search) });
    }
    res.status(200).json(result);
  }
);

// Search suggestions (instant autocomplete): lightweight, multi-section.
// Returns top matching products + brands + categories for the header
// search-as-you-type dropdown. Kept separate from getAllProducts so the
// payload stays tiny (no facets, no pagination, projection-limited) and the
// query path is optimized for sub-100ms response on every keystroke.
export const getSearchSuggestions = controllerWrapper(
  "getSearchSuggestions",
  async (req, res) => {
    const raw = String(req.query.q ?? req.query.search ?? "").trim();
    if (advancedSearchEnabled() || process.env.CATALOGUE_SEARCH_ENGINE === "meili") res.set("Cache-Control", "no-store");
    // Require 2+ chars so a single letter doesn't scan the whole catalog.
    if (raw.length < 2) {
      return res
        .status(200)
        .json({ success: true, products: [], brands: [], categories: [] });
    }

    const search = catalogueSearch(raw, { autocomplete: true });
    const rxs = search.tokens;
    if (!rxs.length) {
      return res.status(200).json({ success: true, products: [], brands: [], categories: [] });
    }
    let plan = await advancedPublicPlan(raw, { $ne: true }, { autocomplete: true });
    if (!plan) {
      const vocabulary = await loadSearchVocabulary();
      const candidates = await indexedCandidates(raw, search, vocabulary);
      plan = mergeIndexedCatalogue(productSearchClauses(search, ...vocabulary), catalogueRank(search), candidates);
    }
    const { clauses, rank } = plan;

    const productFilter = {
      isActive: true,
      deleted: { $ne: true },
      approvalStatus: "approved",
      // Same rule as the full search: typing a name finds the product even
      // while its section is unpublished.
      audience: ANY_AUDIENCE,
      $and: clauses,
      ...(search.maxPrice === undefined ? {} : { price: { $gt: 0, $lte: search.maxPrice } }),
    };

    // Brands/categories: match any token on name or nameAr.
    const orNameFilter = {
      $or: rxs.flatMap((rx) => [{ name: rx }, { nameAr: rx }]),
    };

    const [products, brands, categories] = await Promise.all([
      Product.aggregate([
        { $match: productFilter },
        ...(rank ? [{ $set: { relevance: rank } }] : []),
        { $sort: { relevance: -1, soldCount: -1, rating: -1, _id: 1 } },
        { $limit: 6 },
        { $project: { name: 1, nameAr: 1, slug: 1, price: 1, salePercentage: 1, saleActive: 1, images: 1 } },
      ]),
      Brand.find({ ...orNameFilter, isActive: true, deleted: { $ne: true } }).select("name nameAr slug logo").limit(4).lean(),
      // Products are findable while their section is unpublished; the section
      // itself is not something to suggest browsing into.
      Category.find({ ...orNameFilter, isActive: true, deleted: { $ne: true } }).select("name nameAr slug").limit(4).lean(),
    ]);

    // Slim products to a single image so the dropdown payload stays small.
    const slimProducts = products.map((p) => ({
      _id: p._id,
      name: p.name,
      nameAr: p.nameAr,
      slug: p.slug,
      price: p.price,
      salePrice: productUnitPrice(p),
      saleActive: p.saleActive,
      image: p.images?.[0]?.url ?? null,
    }));

    res
      .status(200)
      .json({ success: true, products: slimProducts, brands, categories });
  }
);

// Get Sale Products
export const getSaleProducts = controllerWrapper(
  "getsaleProducts",
  async (req, res) => {
    const { page = 1, limit = 20 } = req.query;
    const result = await paginateProducts({
      filter: { saleActive: true, isActive: true, deleted: false },
      sort: { createdAt: -1 },
      page,
      limit,
    });
    res.status(200).json(result);
  }
);

// Get Product By Id
export const getProductById = controllerWrapper(
  "getProductById",
  async (req, res) => {
    const { productId } = req.params;
    /*
      A product page for something that is not on sale is a page that should
      not exist. This was a bare `findById`, so an archived or rejected
      product kept a working, edge-cached URL — and `getProductBySlug` beside
      it already excluded deleted rows, so the two disagreed about the same
      product depending on which link you followed.

      Staff reach unpublished products through the dashboard, which uses
      `/manage` and its own handlers.
    */
    const product = await Product.findOne({
      _id: productId,
      isActive: true,
      deleted: { $ne: true },
      approvalStatus: "approved",
    })
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo")
      .populate("reviews.user", "name");
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    res.status(200).json({ success: true, data: product });
  }
);

// Get Product By Slug (SEO-friendly)
export const getProductBySlug = controllerWrapper(
  "getProductBySlug",
  async (req, res) => {
    const { slug } = req.params;
    // `deleted` alone was not enough — a deactivated or unapproved product
    // still rendered its own page. Matches getProductById above.
    const product = await Product.findOne({
      slug,
      isActive: true,
      deleted: { $ne: true },
      approvalStatus: "approved",
    })
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo")
      .populate("reviews.user", "name");
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    res.status(200).json({ success: true, data: product });
  }
);

// Bulk Update Products (admin)
export const bulkUpdateProducts = controllerWrapper(
  "bulkUpdateProducts",
  async (req, res) => {
    const { ids, updateData } = req.body;
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "ids array is required" });
    }
    if (!updateData || Object.keys(updateData).length === 0) {
      return res
        .status(400)
        .json({ success: false, message: "updateData is required" });
    }

    // Whitelist allowed bulk-update fields
    //
    // The sale window and the quantity ladder are here for the same reason the
    // percentage is: they are set per product in the edit modal, and a campaign
    // that spans a hundred products was a hundred modals. The whitelist is what
    // keeps this endpoint from becoming "patch any field you like" — a field is
    // added deliberately or not at all.
    const allowed = [
      "price", "stock", "isActive", "featured", "saleActive",
      "salePercentage", "category", "brand", "minOrderQty",
      "saleStartsAt", "saleEndsAt", "bulkPricing",
    ];
    const sanitized = {};
    for (const key of allowed) {
      if (updateData[key] !== undefined) sanitized[key] = updateData[key];
    }

    // The three new ones carry structure, so they are checked before they are
    // written. `updateMany` does not run the sub-schema validators the way a
    // document save does, so a malformed ladder would otherwise land in the
    // database and only surface at the checkout that tried to price with it.

    if (sanitized.bulkPricing !== undefined) {
      const ladder = sanitized.bulkPricing;
      if (!Array.isArray(ladder) || ladder.length > 10) {
        return res.status(400).json({
          success: false,
          message: "bulkPricing must be an array of at most 10 tiers.",
        });
      }
      const clean = [];
      for (const tier of ladder) {
        const minQty = Number(tier?.minQty);
        const unitPrice = Number(tier?.unitPrice);
        if (!Number.isFinite(minQty) || minQty < 1 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
          return res.status(400).json({
            success: false,
            message: "Every tier needs a minQty of at least 1 and a unitPrice above 0.",
          });
        }
        clean.push({ minQty, unitPrice });
      }
      // Ascending by quantity, because that is the order the pricing code walks
      // it in; an unsorted ladder silently prices at the wrong tier.
      clean.sort((a, b) => a.minQty - b.minQty);
      if (new Set(clean.map((t) => t.minQty)).size !== clean.length) {
        return res.status(400).json({
          success: false,
          message: "Two tiers cannot start at the same quantity.",
        });
      }
      sanitized.bulkPricing = clean;
    }

    for (const key of ["saleStartsAt", "saleEndsAt"]) {
      if (sanitized[key] === undefined) continue;
      // null is meaningful: it clears the window, which is how an open-ended
      // sale is expressed.
      if (sanitized[key] === null || sanitized[key] === "") {
        sanitized[key] = null;
        continue;
      }
      const when = new Date(sanitized[key]);
      if (Number.isNaN(when.getTime())) {
        return res.status(400).json({
          success: false,
          message: `${key} is not a date.`,
        });
      }
      sanitized[key] = when;
    }

    if (
      sanitized.saleStartsAt instanceof Date &&
      sanitized.saleEndsAt instanceof Date &&
      sanitized.saleEndsAt <= sanitized.saleStartsAt
    ) {
      return res.status(400).json({
        success: false,
        message: "The sale has to end after it starts.",
      });
    }

    /*
      The plain numbers need checking too, for the same reason the structured
      fields above do: `updateMany` runs no validators, so the schema's own
      `min: 0, max: 100` on salePercentage and `min: 0` on price and stock are
      not enforced on this path at all.

      A negative percentage is the one that costs money rather than merely
      looking wrong. `salePrice` is `price * (1 - salePercentage / 100)`, so
      `salePercentage: -50` prices the product at 150% of list — and the
      checkout reads that same virtual, so the customer is charged it. Above
      100 gives a negative price; a negative `stock` puts a product below zero
      with nothing to sell; `minOrderQty: 0` is a minimum that cannot be met.
    */
    const NUMERIC_BOUNDS = {
      price: { min: 0, integer: false, label: "Price cannot be negative." },
      stock: { min: 0, integer: true, label: "Stock cannot be negative." },
      salePercentage: {
        min: 0,
        max: 100,
        integer: false,
        label: "Sale percentage has to be between 0 and 100.",
      },
      minOrderQty: {
        min: 1,
        integer: true,
        label: "Minimum order quantity has to be at least 1.",
      },
    };
    for (const [key, rule] of Object.entries(NUMERIC_BOUNDS)) {
      if (sanitized[key] === undefined) continue;
      const value = Number(sanitized[key]);
      if (
        !Number.isFinite(value) ||
        value < rule.min ||
        (rule.max !== undefined && value > rule.max) ||
        (rule.integer && !Number.isInteger(value))
      ) {
        return res.status(400).json({ success: false, message: rule.label });
      }
      sanitized[key] = value;
    }

    /*
      And a sale that is switched on has to discount something. `saleActive`
      with a zero percentage puts a "Sale" badge on a product and strikes
      through a price identical to the one beside it — the shop advertising a
      saving of nothing.
    */
    if (sanitized.saleActive === true) {
      const pct =
        sanitized.salePercentage !== undefined ? Number(sanitized.salePercentage) : undefined;
      if (pct !== undefined && pct <= 0) {
        return res.status(400).json({
          success: false,
          message: "A sale needs a percentage above 0. Leave it off instead.",
        });
      }
    }

    const result = await Product.updateMany(
      { _id: { $in: ids } },
      { $set: sanitized }
    );

    res.status(200).json({
      success: true,
      modifiedCount: result.modifiedCount,
      matchedCount: result.matchedCount,
    });
  }
);

// Storefront Products (optimized public endpoint with facets)
export const getStorefrontProducts = controllerWrapper(
  "getStorefrontProducts",
  async (req, res) => {
    const timing = catalogueTiming(res);
    const parseDone = timing.start("parse");
    const {
      page = 1, limit = 20, search, category, brand,
      minPrice, maxPrice, rating, sortBy, inStock, onSale, featured, technical,
    } = req.query;
    parseDone();
    const inputs = [search, category, brand, minPrice, maxPrice, rating, sortBy, inStock, onSale, featured, technical];
    const invalidNumbers = [minPrice, maxPrice, rating].some(value =>
      value !== undefined && (!/^\d{1,9}(?:\.\d{1,4})?$/.test(value) || !Number.isFinite(Number(value))));
    if (inputs.some(value => value !== undefined && (typeof value !== "string" || value.length > 320))
        || invalidNumbers || [category, brand].some(value => value && !value.split(",").every(id => /^[a-f0-9]{24}$/i.test(id.trim())))) {
      return res.status(400).json({ success: false, message: "Invalid search filters" });
    }

    const query = {
      isActive: true,
      deleted: false,
      approvalStatus: "approved",
    };

    if (search && (advancedSearchEnabled() || process.env.CATALOGUE_SEARCH_ENGINE === "meili")) res.set("Cache-Control", "no-store");
    const searchPlan = await advancedPublicPlan(search, false, { timing })
      ?? await buildSearchFilter(search, { hybrid: !sortBy || sortBy === "relevance", timing });
    const effectiveSort = sortBy && sortBy !== "relevance" ? sortBy : searchPlan?.sort ?? sortBy;
    if (searchPlan?.clauses.length) query.$and = searchPlan.clauses;
    if (process.env.CATALOGUE_SEARCH_V5 === "true" && search && !searchPlan?.exact) {
      const family = searchPlan?.understood?.category ?? "";
      const normalized = String(family).toLowerCase();
      const device = /laptop/.test(normalized) ? "laptop" : /camera/.test(normalized) ? "camera"
        : /printer/.test(normalized) ? "printer" : /router/.test(normalized) ? "router"
          : /recorder/.test(normalized) ? "recorder"
            : process.env.CATALOGUE_SEARCH_V6 === "true" && /access point/.test(normalized) ? "accessPoint" : null;
      const exclusion = deviceExclusion(search, device);
      if (exclusion) query.$and = [...(query.$and ?? []), exclusion];
    }
    if (searchPlan) query.audience = ANY_AUDIENCE;
    // A category selected from the menu may be a branch rather than a leaf, and
    // products hang off the leaves. Matching the subtree is what makes clicking
    // "Laptop" show laptops instead of an empty page.
    // The sidebar lets several categories and several brands be ticked at
    // once, so both arrive as comma-separated lists. One value is the same
    // thing with a list of one.
    const list = (v) =>
      String(v || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);

    const categoryIds = [...new Set(list(category))];
    if (categoryIds.length) {
      // Pooled in one place so the brand facets beside this list cannot
      // disagree with it about what the selection covers.
      const pool = await pooledCategoryIds(categoryIds);
      // One id stays a plain equality match, so the existing index is used
      // exactly as it was before any of this.
      query.category = pool.length === 1 ? pool[0] : { $in: pool };

      const inBranch = await Promise.all(categoryIds.map((id) => isElectronicsCategory(id)));
      if (inBranch.some(Boolean)) query.audience = ANY_AUDIENCE;
    }
    const brandIds = list(brand);
    if (brandIds.length) query.brand = brandIds.length === 1 ? brandIds[0] : { $in: brandIds };
    if (inStock === "true") query.stock = { $gt: 0 };
    // The catalogue page offers these two beside "In stock", and they were the
    // only filters it could not hand to the server.
    if (featured === "true") query.featured = true;
    if (onSale === "true") {
      query.saleActive = true;
      query.salePercentage = { $gt: 0 };
    }
    if (rating) query.rating = { $gte: Number(rating) };
    if (minPrice || maxPrice || searchPlan?.maxPrice !== undefined || searchPlan?.minPrice !== undefined) {
      query.price = {};
      if (minPrice) query.price.$gte = Number(minPrice);
      if (maxPrice) {
        query.price.$lte = Number(maxPrice);
        query.price.$gt = 0;
      }
      if (searchPlan?.minPrice !== undefined) {
        query.price.$gte = Math.max(query.price.$gte ?? 0, searchPlan.minPrice);
      }
      if (searchPlan?.maxPrice !== undefined) {
        query.price.$gt = 0;
        if (searchPlan.maxPriceExclusive) query.price.$lt = searchPlan.maxPrice;
        else query.price.$lte = Math.min(query.price.$lte ?? Infinity, searchPlan.maxPrice);
      }
    }

    const rank = searchPlan && (!effectiveSort || effectiveSort === "relevance") ? searchPlan.rank : null;
    let sortOption = rank ? { soldCount: -1, rating: -1, _id: 1 } : { createdAt: -1, _id: 1 };
    switch (effectiveSort) {
      case "price_asc": sortOption = { price: 1 }; break;
      case "price_desc": sortOption = { price: -1 }; break;
      case "newest": sortOption = { createdAt: -1 }; break;
      case "best_selling": sortOption = { soldCount: -1 }; break;
      case "top_rated": sortOption = { rating: -1 }; break;
      case "name_asc": sortOption = { name: 1 }; break;
      case "name_desc": sortOption = { name: -1 }; break;
    }

    // Stable pagination for products with the same price or import timestamp.
    sortOption._id = sortOption._id ?? 1;

    const mongooseQuery = Product.find(query)
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .sort(sortOption);

    const castFilter = mongooseQuery.cast(Product);
    let filterForAggregation = castFilter.audience === undefined
      ? { ...castFilter, ...HIDE_ELECTRONICS }
      : castFilter;
    const technicalFilter = parseTechnicalFilter(technical);
    if (technical && (!searchPlan?.knowledge || !technicalFilter)) {
      return res.status(400).json({ success: false, message: "Invalid technical filter for this search" });
    }
    let knowledge;
    if (searchPlan?.knowledge) {
      const knowledgeDone = timing.start("mongo_knowledge");
      const candidateFilter = filterForAggregation;
      const classified = await classifyCatalogueCandidates(Product, candidateFilter, { ...searchPlan.knowledge, selected: technicalFilter });
      const candidates = classified.potential.concat(classified.alternatives).map(row => row.productId);
      if (candidates.length) {
        const preview = await paginateProducts({
          filter: { ...candidateFilter, _id: { $in: candidates } },
          limit: candidates.length, totalCount: candidates.length,
        });
        const dataById = new Map(preview.data.map(row => [String(row._id), row]));
        const withProduct = rows => rows.flatMap(row => {
          const product = dataById.get(String(row.productId));
          return product ? [{ product, missing: row.missing }] : [];
        });
        classified.potential = withProduct(classified.potential);
        classified.alternatives = withProduct(classified.alternatives);
      }
      filterForAggregation = { ...candidateFilter, _id: { $in: classified.ids } };
      mongooseQuery.where({ _id: { $in: classified.ids } });
      knowledge = {
        counts: classified.counts, potential: classified.potential, alternatives: classified.alternatives,
        required: Object.keys(searchPlan.knowledge.requirements), filters: classified.filters,
        totals: { verified: classified.ids.length, potential: classified.counts.potential, alternatives: classified.counts.alternative },
        displayed: { potential: classified.potential.length, alternatives: classified.alternatives.length },
      };
      knowledgeDone();
    }
    const facetsDone = timing.start("mongo_facets");
    const summary = catalogueFacets(filterForAggregation).finally(facetsDone);
    const totalCount = summary.then(result => result.total);
    const mongoDone = timing.start("mongo_listing");
    const [result, { facets }] = await Promise.all([
      rank
        ? paginateProducts({ filter: filterForAggregation, sort: sortOption, rank, page, limit, totalCount, onListingComplete: mongoDone })
        : paginateQuery(page, limit, mongooseQuery, true, totalCount).finally(mongoDone),
      summary,
    ]);

    if (knowledge) {
      knowledge.displayed.verified = result.data.length;
      if (search && !result.total && knowledge.counts.noEvidence) {
        logEventSafe({ type: "search_missing_evidence", query: search });
      }
    }
    if (search && result.total === 0) {
      logEventSafe({ type: "search_no_results", query: String(search) });
    }
    const clarification = result.total === 0
      ? searchPlan?.clarification ?? (searchPlan?.requiresEvidence ? "verifiedSpecs" : null)
      : null;
    const searchDetails = searchPlan?.understood || searchPlan?.exact ? {
      mode: searchPlan.exact ? "identity" : searchPlan.understood.intent,
      ...(searchPlan.exact ? { matchType: searchPlan.exact } : {}),
      interpretation: searchPlan.understood,
      clarification,
      ...(knowledge ? { knowledge } : {}),
    } : undefined;
    timing.send({ ...result, facets, ...(searchDetails ? { searchDetails } : {}) });
  }
);

// Update Product
export const updateProduct = controllerWrapper(
  "updateProduct",
  async (req, res) => {
    const { productId } = req.params;
    const updateData = req.body;
    if (!updateData || Array.isArray(updateData)) {
      return res.status(400).json({ success: false, message: "Expected product fields" });
    }
    if (updateData.bulkPricing !== undefined) {
      updateData.bulkPricing = normalizeBulkPricing(updateData.bulkPricing);
    }

    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    const auditFields = [
      "name",
      "price",
      "stock",
      "isActive",
      "approvalStatus",
      "saleActive",
      "salePercentage",
      "category",
      "brand",
    ];
    const snap = (p) =>
      auditFields.reduce((o, f) => {
        o[f] = p?.[f]?.toString?.() ?? p?.[f];
        return o;
      }, {});
    const beforeSnap = snap(product);

    if (req.user.role === "store") {
      // Vendors cannot self-approve or publish directly
      delete updateData.isActive;
      delete updateData.approvalStatus;
      delete updateData.approvalNotes;
      delete updateData.approvedBy;
      delete updateData.approvedAt;

      Object.assign(product, updateData);
      product.approvalStatus = "pending";
      product.isActive = false;
      product.approvedBy = undefined;
      product.approvedAt = undefined;
      product.approvalNotes = undefined;

      await product.save();
      logAudit(req, "product.updated", "product", product._id, { name: product.name }, {
        changes: diff(beforeSnap, snap(product), auditFields),
        category: "admin",
      });
      return res.status(200).json({ success: true, product });
    }

    const updatedProduct = await Product.findByIdAndUpdate(
      productId,
      updateData,
      {
        new: true,
        runValidators: true,
      }
    );
    logAudit(req, "product.updated", "product", updatedProduct._id, {
      name: updatedProduct.name,
    }, {
      changes: diff(beforeSnap, snap(updatedProduct), auditFields),
      category: "admin",
    });
    res.status(200).json({ success: true, product: updatedProduct });
  }
);

export const getProductApprovals = controllerWrapper(
  "getProductApprovals",
  async (req, res) => {
    const { status = "pending", page = 1, limit = 20, storeId } = req.query;
    const query = {
      deleted: false,
    };

    if (status !== "all") query.approvalStatus = status;
    if (storeId) query.store = storeId;

    const mongooseQuery = Product.find(query)
      .populate("store")
      .populate("brand")
      .populate("category")
      .populate("createdBy", "name email role")
      .sort({ createdAt: -1 });

    const result = await paginateQuery(page, limit, mongooseQuery);
    res.status(200).json(result);
  }
);

export const approveProduct = controllerWrapper(
  "approveProduct",
  async (req, res) => {
    const { productId } = req.params;
    const { note } = req.body || {};

    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    product.approvalStatus = "approved";
    product.isActive = true;
    product.approvedBy = req.user._id;
    product.approvedAt = new Date();
    product.approvalNotes = note;

    await product.save();

    // Notify store owner
    const store = await mongoose.model("Store").findById(product.store).populate("owner");
    if (store?.owner) {
      await Notification.create({
        user: store.owner._id,
        title: "Product Approved",
        message: `Your product "${product.name}" has been approved and published`,
        type: "product_approval",
      });
    }

    logAudit(req, "product.approved", "product", product._id, { name: product.name, note });
    res.status(200).json({ success: true, product });
  }
);

export const rejectProduct = controllerWrapper(
  "rejectProduct",
  async (req, res) => {
    const { productId } = req.params;
    const { reason } = req.body || {};

    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    product.approvalStatus = "rejected";
    product.isActive = false;
    product.approvedBy = req.user._id;
    product.approvedAt = new Date();
    product.approvalNotes = reason || "No reason provided";

    await product.save();

    // Notify store owner
    const store = await mongoose.model("Store").findById(product.store).populate("owner");
    if (store?.owner) {
      await Notification.create({
        user: store.owner._id,
        title: "Product Rejected",
        message: `Your product "${product.name}" was rejected. Reason: ${product.approvalNotes}`,
        type: "product_approval",
      });
    }

    logAudit(req, "product.rejected", "product", product._id, { name: product.name, reason });
    res.status(200).json({ success: true, product });
  }
);

// Delete Product (hard delete)
export const deleteProduct = controllerWrapper(
  "deleteProduct",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findByIdAndDelete(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    logAudit(req, "product.deleted", "product", productId, { name: product.name });
    res.status(200).json({ success: true, message: "Product deleted" });
  }
);

// Soft Delete Product
export const softDeleteProduct = controllerWrapper(
  "softDeleteProduct",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findByIdAndUpdate(
      productId,
      { deleted: true },
      { new: true }
    );
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    res
      .status(200)
      .json({ success: true, message: "Product marked as deleted" });
    logAudit(req, "product.archived", "product", req.params.productId);
  }
);

// Restore Product
export const restoreProduct = controllerWrapper(
  "restoreProduct",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findByIdAndUpdate(
      productId,
      { deleted: false },
      { new: true }
    );
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    logAudit(req, "product.restored", "product", req.params.productId);
    res.status(200).json({ success: true, message: "Product restored" });
  }
);

// Toggle Sale Status
export const toggleSaleProduct = controllerWrapper(
  "toggleSaleProduct",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    product.saleActive = !product.saleActive;
    logAudit(req, "product.sale_toggled", "product", product._id, { saleActive: product.saleActive });
    await product.save();
    res.status(200).json({ success: true, saleActive: product.saleActive });
  }
);

// Schedule a flash sale: set percentage + optional start/end window. The
// sale-scheduler cron flips saleActive across the window, but we also resolve
// the current state immediately so the change is visible without waiting.
export const scheduleSale = controllerWrapper(
  "scheduleSale",
  async (req, res) => {
    const { productId } = req.params;
    const { salePercentage, saleStartsAt, saleEndsAt, clear } = req.body;

    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    if (clear) {
      product.saleActive = false;
      product.salePercentage = 0;
      product.saleStartsAt = null;
      product.saleEndsAt = null;
      await product.save();
      return res.status(200).json({ success: true, product });
    }

    const pct = Number(salePercentage);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      return res.status(400).json({
        success: false,
        message: "salePercentage must be between 1 and 100",
      });
    }

    const start = saleStartsAt ? new Date(saleStartsAt) : null;
    const end = saleEndsAt ? new Date(saleEndsAt) : null;
    if (start && isNaN(start.getTime())) {
      return res.status(400).json({ success: false, message: "Invalid saleStartsAt" });
    }
    if (end && isNaN(end.getTime())) {
      return res.status(400).json({ success: false, message: "Invalid saleEndsAt" });
    }
    if (start && end && end <= start) {
      return res.status(400).json({
        success: false,
        message: "saleEndsAt must be after saleStartsAt",
      });
    }

    product.salePercentage = pct;
    product.saleStartsAt = start;
    product.saleEndsAt = end;

    // Resolve current state: active when now is within [start, end).
    const now = Date.now();
    const started = !start || start.getTime() <= now;
    const notEnded = !end || end.getTime() > now;
    product.saleActive = started && notEnded;

    await product.save();
    res.status(200).json({ success: true, product });
  }
);

// Toggle Featured Status
export const toggleFeaturedProduct = controllerWrapper(
  "toggleFeaturedProduct",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    product.featured = !product.featured;
    logAudit(req, "product.featured_toggled", "product", product._id, { featured: product.featured });
    await product.save();
    res.status(200).json({ success: true, featured: product.featured });
  }
);

// Update Product Stock
export const updateProductStock = controllerWrapper(
  "updateProductStock",
  async (req, res) => {
    const { productId } = req.params;
    const { stock } = req.body;
    const product = await Product.findByIdAndUpdate(
      productId,
      { stock },
      { new: true, runValidators: true }
    );
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    logAudit(req, "product.stock_updated", "product", productId, { stock });
    res.status(200).json({ success: true, product });
  }
);

// Filter Products
export const filterProducts = controllerWrapper(
  "filterProducts",
  async (req, res) => {
    const {
      category,
      brand,
      minPrice,
      maxPrice,
      rating,
      featured,
      saleActive,
      store,
      attributes,
      page = 1,
      limit = 20,
    } = req.query;
    /*
      Public, so it starts from what is for sale rather than from everything.
      This was `{}` — the filter page listed archived products, deactivated
      ones, and vendors' products still waiting on approval.
    */
    let query = { isActive: true, deleted: { $ne: true }, approvalStatus: "approved" };
    if (category) query.category = await categoryFilterValue(category);
    if (brand) query.brand = brand;
    if (store) query.store = store;
    if (featured !== undefined) query.featured = featured;
    if (saleActive !== undefined) query.saleActive = saleActive;
    if (rating) query.rating = { $gte: Number(rating) };
    if (minPrice || maxPrice) {
      query.price = {};
      if (minPrice) query.price.$gte = Number(minPrice);
      if (maxPrice) query.price.$lte = Number(maxPrice);
      if (searchPlan?.minPrice !== undefined) {
        query.price.$gte = Math.max(query.price.$gte ?? 0, searchPlan.minPrice);
      }
    }
    // Filter by attributes (array of {name, value})
    if (attributes) {
      try {
        const attrs = JSON.parse(attributes);
        if (Array.isArray(attrs)) {
          query.$and = attrs.map((attr) => ({
            attributes: { $elemMatch: attr },
          }));
        }
      } catch {}
    }
    const mongooseQuery = Product.find(query)
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo");
    const result = await paginateQuery(page, limit, mongooseQuery);
    res.status(200).json(result);
  }
);

// Get Featured Products
export const getFeaturedProducts = controllerWrapper(
  "getFeaturedProducts",
  async (req, res) => {
    const { page = 1, limit = 20 } = req.query;
    const result = await paginateProducts({
      filter: { featured: true, isActive: true, deleted: false },
      sort: { createdAt: -1 },
      page,
      limit,
    });
    res.status(200).json(result);
  }
);

// Get Products By Category
export const getProductsByCategory = controllerWrapper(
  "getProductsByCategory",
  async (req, res) => {
    const { categoryId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const query = {
      category: await categoryFilterValue(categoryId),
      isActive: true,
      deleted: false,
    };
    const mongooseQuery = Product.find(query)
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo");
    const result = await paginateQuery(page, limit, mongooseQuery);
    res.status(200).json(result);
  }
);

// Get Products By Brand
export const getProductsByBrand = controllerWrapper(
  "getProductsByBrand",
  async (req, res) => {
    const { brandId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const query = {
      brand: brandId,
      isActive: true,
      deleted: false,
    };
    const mongooseQuery = Product.find(query)
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo");
    const result = await paginateQuery(page, limit, mongooseQuery);
    res.status(200).json(result);
  }
);

// Get Products By Store
export const getStoreProducts = controllerWrapper(
  "getStoreProducts",
  async (req, res) => {
    const { storeId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const query = {
      store: storeId,
      isActive: true,
      deleted: false,
    };
    const mongooseQuery = Product.find(query)
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .populate("store", "storeName logo");
    const result = await paginateQuery(page, limit, mongooseQuery);
    res.status(200).json(result);
  }
);

// Reviews
export const checkReviewEligibility = controllerWrapper(
  "checkReviewEligibility",
  async (req, res) => {
    const { productId } = req.params;
    const userId = req.user._id;

    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    const hasPaidOrder = await Order.exists({
      user: userId,
      "orderItems.product": productId,
      cancelled: { $ne: true },
      status: { $ne: "cancelled" },
    });

    return res.status(200).json({
      success: true,
      eligible: Boolean(hasPaidOrder),
    });
  }
);

export const addProductReview = controllerWrapper(
  "addProductReview",
  async (req, res) => {
    const { productId } = req.params;
    const { rating, comment } = req.body;
    const userId = req.user._id;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });

    // Ensure the user has paid for this product before leaving a review
    const hasPaidOrder = await Order.exists({
      user: userId,
      "orderItems.product": productId,
      cancelled: { $ne: true },
      status: { $ne: "cancelled" },
    });

    if (!hasPaidOrder) {
      return res.status(403).json({
        success: false,
        message: "You can only review products you have purchased",
      });
    }
    // Prevent duplicate review by same user
    if (product.reviews.some((r) => r.user.toString() === userId.toString())) {
      return res.status(400).json({
        success: false,
        message: "You have already reviewed this product",
      });
    }
    product.reviews.push({ user: userId, rating, comment });
    // Update average rating
    // product.rating =
    //   product.reviews.reduce((acc, r) => acc + r.rating, 0) /
    //   product.reviews.length;
    product.calculateRating();
    await product.save();

    try {
      const store = await Store.findById(product.store).select("owner");
      if (store?.owner) {
        await Notification.create({
          user: store.owner,
          title: "New Product Review",
          message: `Your product "${product.name}" received a new review from ${req.user.name || "A customer"}`,
          type: "product",
        });
      }
    } catch (error) {
      console.error("Could not notify the store of a saved review:", error.name);
    }

    logAudit(req, "review.created", "product", product._id, {
      productName: product.name,
      rating,
    }, { category: "customer" });

    res.status(201).json({ success: true, reviews: product.reviews });
  }
);

export const updateProductReview = controllerWrapper(
  "updateProductReview",
  async (req, res) => {
    const { productId, reviewId } = req.params;
    const { rating, comment } = req.body;
    const userId = req.user._id;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    const review = product.reviews.id(reviewId);
    if (!review)
      return res
        .status(404)
        .json({ success: false, message: "Review not found" });
    if (review.user.toString() !== userId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Not authorized to update this review",
      });
    }
    if (rating !== undefined) review.rating = rating;
    if (comment !== undefined) review.comment = comment;
    // Update average rating
    // product.rating =
    //   product.reviews.reduce((acc, r) => acc + r.rating, 0) /
    //   product.reviews.length;
    product.calculateRating();
    await product.save();
    res.status(200).json({ success: true, review });
  }
);

export const deleteProductReview = controllerWrapper(
  "deleteProductReview",
  async (req, res) => {
    const { productId, reviewId } = req.params;
    const userId = req.user._id;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    const review = product.reviews.id(reviewId);
    if (!review)
      return res
        .status(404)
        .json({ success: false, message: "Review not found" });
    if (review.user.toString() !== userId.toString()) {
      return res.status(403).json({
        success: false,
        message: "Not authorized to delete this review",
      });
    }
    // review.remove(); // this does not delete the product from the array fix it
    product.reviews = product.reviews.filter(
      (r) => r._id.toString() !== reviewId
    );
    // Update average rating
    // product.rating =
    //   product.reviews.length > 0
    //     ? product.reviews.reduce((acc, r) => acc + r.rating, 0) /
    //       product.reviews.length
    //     : 0;
    product.calculateRating();
    await product.save();
    res.status(200).json({ success: true, message: "Review deleted" });
  }
);

// Features
export const getProductFeatures = controllerWrapper(
  "getProductFeatures",
  async (req, res) => {
    const { productId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const product = await Product.findById(productId, "features");
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    // Paginate features array manually
    const total = product.features.length;
    const start = (page - 1) * limit;
    const end = start + Number(limit);
    const data = product.features.slice(start, end);
    const pages = Math.ceil(total / limit);
    res.status(200).json({
      success: true,
      data,
      total,
      limit: Number(limit),
      page: Number(page),
      pages,
    });
  }
);

export const addProductFeature = controllerWrapper(
  "addProductFeature",
  async (req, res) => {
    const { productId } = req.params;
    const { feature } = req.body;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    product.features.push(feature);
    await product.save();
    res.status(201).json({ success: true, features: product.features });
  }
);

export const updateProductFeature = controllerWrapper(
  "updateProductFeature",
  async (req, res) => {
    const { productId } = req.params;
    const { features } = req.body;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    if (!Array.isArray(features) || features.length === 0)
      return res
        .status(400)
        .json({ success: false, message: "Features must be an array" });

    product.features = features;
    await product.save();
    res.status(200).json({ success: true, features: product.features });
  }
);

export const deleteProductFeature = controllerWrapper(
  "deleteProductFeature",
  async (req, res) => {
    const { productId, featureId } = req.params;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    if (!product.features[featureId])
      return res
        .status(404)
        .json({ success: false, message: "Feature not found" });
    product.features.splice(featureId, 1);
    await product.save();
    res.status(200).json({ success: true, features: product.features });
  }
);

// Attributes
export const getProductAttributes = controllerWrapper(
  "getProductAttributes",
  async (req, res) => {
    const { productId } = req.params;
    const { page = 1, limit = 20 } = req.query;
    const product = await Product.findById(productId, "attributes");
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    // Paginate attributes array manually
    const total = product.attributes.length;
    const start = (page - 1) * limit;
    const end = start + Number(limit);
    const data = product.attributes.slice(start, end);
    const pages = Math.ceil(total / limit);
    res.status(200).json({
      success: true,
      data,
      total,
      limit: Number(limit),
      page: Number(page),
      pages,
    });
  }
);

export const addProductAttribute = controllerWrapper(
  "addProductAttribute",
  async (req, res) => {
    const { productId } = req.params;
    const { name, value } = req.body;
    const product = await Product.findById(productId);
    if (!product)
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    product.attributes.push({ name, value });
    await product.save();
    res.status(201).json({ success: true, attributes: product.attributes });
  }
);

export const updateProductAttribute = controllerWrapper(
  "updateProductAttribute",
  async (req, res) => {
    const { productId, attributeId } = req.params;
    const { name, value } = req.body;

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    // Find the attribute by its _id (not array index)
    const attribute = product.attributes.id(attributeId);
    if (!attribute) {
      return res.status(404).json({
        success: false,
        message: "Attribute not found",
      });
    }

    // Update only provided fields
    if (name !== undefined) attribute.name = name;
    if (value !== undefined) attribute.value = value;

    await product.save();

    res.status(200).json({
      success: true,
      attributes: product.attributes,
    });
  }
);

export const deleteProductAttribute = controllerWrapper(
  "deleteProductAttribute",
  async (req, res) => {
    const { productId, attributeId } = req.params;

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    // Find the index of the attribute by its _id
    const attributeIndex = product.attributes.findIndex(
      (attr) => attr._id.toString() === attributeId
    );

    if (attributeIndex === -1) {
      return res.status(404).json({
        success: false,
        message: "Attribute not found",
      });
    }

    // Remove the attribute from the array
    product.attributes.splice(attributeIndex, 1);
    await product.save();

    res.status(200).json({
      success: true,
      attributes: product.attributes,
    });
  }
);

// Get Best Sellers Products
export const getBestSellers = controllerWrapper(
  "getBestSellers",
  async (req, res) => {
    const { page = 1, limit = 10 } = req.query;
    const result = await paginateProducts({
      filter: { isActive: true, deleted: false },
      sort: { soldCount: -1 },
      page,
      limit,
    });
    res.status(200).json(result);
  }
);

// Get Newest Products
export const getNewestProducts = controllerWrapper(
  "getNewestProducts",
  async (req, res) => {
    const { page = 1, limit = 10 } = req.query;
    const result = await paginateProducts({
      filter: { isActive: true, deleted: false },
      sort: { createdAt: -1 },
      page,
      limit,
    });
    res.status(200).json(result);
  }
);
export const getMostRatedProducts = controllerWrapper(
  "getMostRatedProducts",
  async (req, res) => {
    const { page = 1, limit = 10 } = req.query;
    const result = await paginateProducts({
      filter: { isActive: true, deleted: false },
      sort: { rating: -1 },
      page,
      limit,
    });
    res.status(200).json(result);
  }
);

// Related products ("you may also like"): same category first, then same
// brand, then top up from bestsellers so the rail is always full.
export const getRelatedProducts = controllerWrapper(
  "getRelatedProducts",
  async (req, res) => {
    const { productId } = req.params;
    const limit = Math.min(Number(req.query.limit) || 8, 20);

    const base = await Product.findById(productId).select("category brand");
    if (!base) {
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    }

    const baseFilter = {
      isActive: true,
      deleted: false,
      approvalStatus: "approved",
    };
    const withRelations = (q) =>
      q
        .sort({ soldCount: -1, rating: -1 })
        .populate("brand", "name slug logo")
        .populate("category", "name nameAr slug")
        .lean();

    const collected = [];
    const seen = new Set([String(base._id)]);
    const pushUnique = (docs) => {
      for (const d of docs) {
        if (collected.length >= limit) break;
        if (seen.has(String(d._id))) continue;
        seen.add(String(d._id));
        collected.push(d);
      }
    };

    if (base.category) {
      pushUnique(
        await withRelations(
          Product.find({
            ...baseFilter,
            category: base.category,
            _id: { $nin: [...seen] },
          }).limit(limit)
        )
      );
    }
    if (collected.length < limit && base.brand) {
      pushUnique(
        await withRelations(
          Product.find({
            ...baseFilter,
            brand: base.brand,
            _id: { $nin: [...seen] },
          }).limit(limit - collected.length)
        )
      );
    }
    if (collected.length < limit) {
      pushUnique(
        await withRelations(
          Product.find({
            ...baseFilter,
            _id: { $nin: [...seen] },
          }).limit(limit - collected.length)
        )
      );
    }

    res.status(200).json({ success: true, data: collected });
  }
);

// Frequently bought together: products that co-occur in real orders with this
// one, ranked by co-occurrence count. Pure signal from purchase history.
export const getFrequentlyBoughtTogether = controllerWrapper(
  "getFrequentlyBoughtTogether",
  async (req, res) => {
    const { productId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ success: false, message: "Invalid product id" });
    }
    const pid = new mongoose.Types.ObjectId(productId);
    const limit = Math.min(Number(req.query.limit) || 6, 12);

    const co = await Order.aggregate([
      { $match: { "orderItems.product": pid } },
      { $unwind: "$orderItems" },
      { $match: { "orderItems.product": { $ne: pid } } },
      { $group: { _id: "$orderItems.product", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: limit },
    ]);

    const ids = co.map((c) => c._id).filter(Boolean);
    if (ids.length === 0) {
      return res.status(200).json({ success: true, data: [] });
    }

    const products = await Product.find({
      _id: { $in: ids },
      isActive: true,
      deleted: false,
    })
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .lean();

    const order = new Map(ids.map((id, i) => [String(id), i]));
    products.sort(
      (a, b) => (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0)
    );

    res.status(200).json({ success: true, data: products });
  }
);

// Admin pricing intelligence: products that have competitor prices, ranked by
// how far above the cheapest competitor they sit (biggest chance to win sales).
// Market-aware (no cost field exists, so this isn't margin-based).
export const getPricingInsights = controllerWrapper(
  "getPricingInsights",
  async (req, res) => {
    const rows = await Product.aggregate([
      {
        $match: {
          isActive: true,
          deleted: false,
          "competitorPrices.0": { $exists: true },
        },
      },
      {
        $project: {
          name: 1,
          price: 1,
          competitorMin: { $min: "$competitorPrices.price" },
          competitorAvg: { $avg: "$competitorPrices.price" },
          competitorCount: { $size: "$competitorPrices" },
        },
      },
      {
        $addFields: {
          premiumPct: {
            $cond: [
              { $gt: ["$competitorMin", 0] },
              {
                $multiply: [
                  {
                    $divide: [
                      { $subtract: ["$price", "$competitorMin"] },
                      "$competitorMin",
                    ],
                  },
                  100,
                ],
              },
              0,
            ],
          },
        },
      },
      { $sort: { premiumPct: -1 } },
      { $limit: 50 },
    ]);

    const insights = rows.map((r) => {
      const premiumPct = Math.round((r.premiumPct || 0) * 10) / 10;
      const position =
        premiumPct > 2 ? "above" : premiumPct < -2 ? "below" : "at";
      // Suggest matching the cheapest competitor when we're priced above market.
      const suggestedPrice =
        position === "above" ? Math.round(r.competitorMin) : r.price;
      return {
        productId: r._id,
        name: r.name,
        price: r.price,
        competitorMin: r.competitorMin,
        competitorAvg: Math.round((r.competitorAvg || 0) * 100) / 100,
        competitorCount: r.competitorCount,
        premiumPct,
        position,
        suggestedPrice,
      };
    });

    res.status(200).json({ success: true, insights });
  }
);

// Batch fetch products by id (used by the "recently viewed" rail) — one
// round-trip instead of N, with the requested order preserved.
export const getProductsByIds = controllerWrapper(
  "getProductsByIds",
  async (req, res) => {
    const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = raw
      .filter((id) => mongoose.Types.ObjectId.isValid(id))
      .slice(0, 50);
    if (ids.length === 0) {
      return res.status(200).json({ success: true, data: [] });
    }

    const products = await Product.find({
      _id: { $in: ids },
      isActive: true,
      deleted: false,
    })
      .populate("brand", "name slug logo")
      .populate("category", "name nameAr slug")
      .lean();

    const order = new Map(ids.map((id, i) => [String(id), i]));
    products.sort(
      (a, b) =>
        (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0)
    );

    res.status(200).json({ success: true, data: products });
  }
);

// cart
export const addProductToCart = controllerWrapper(
  "addProductToCart",
  async (req, res) => {
    const { productId, quantity = 1, installation = false } = req.body;
    const userId = req.user._id;

    // Validate product exists
    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    /*
      A product priced on request cannot go in a basket.

      Zero is how "ask us" is stored — there is no null in a Number field — and
      createOrder refuses any line priced at zero, correctly, because the
      arithmetic would otherwise total a fifty-thousand-pound laptop at nothing.
      But nothing refused it here, so one could be added and sit there, and then
      the whole checkout failed on it: not that one line, the entire order. The
      customer could buy nothing at all until they worked out which item was to
      blame and removed it.

      The wishlist is where they came from. It draws its own cards rather than
      reusing ProductCard, so it has an Add to Cart button where the rest of the
      shop offers a quote, and its "add everything" loop skips only items out of
      stock.

      Refused at the one door every one of those goes through, rather than at
      each of them.
    */
    if (!(product.price > 0)) {
      return res.status(400).json({
        success: false,
        message:
          "This product is priced on request. Ask for a quotation instead of adding it to the basket.",
        priceOnRequest: true,
        productId: String(product._id),
      });
    }

    // Find user and validate
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    // Check if product already in cart
    const existingItemIndex = user.cart.findIndex(
      (item) =>
        (item.type === "product" || !item.type) &&
        item.product.toString() === productId
    );

    // Only honour the flag if this product actually offers fitting, so a
    // hand-made request can't attach a service that was never published.
    const wantsInstallation = !!installation && !!product.installation?.offered;

    if (existingItemIndex > -1) {
      // Update quantity if exists
      user.cart[existingItemIndex].quantity += quantity;
      // Adding it again with fitting ticked upgrades the line; it never
      // silently drops fitting the customer already asked for.
      if (wantsInstallation) user.cart[existingItemIndex].installation = true;
    } else {
      // Add new item if doesn't exist
      user.cart.push({
        type: "product",
        product: productId, // Note: using 'product' not 'productId'
        quantity,
        installation: wantsInstallation,
      });
    }

    await user.save();

    // Populate product details in response if needed
    const populatedUser = await User.findById(userId).populate("cart.product");

    res.status(201).json({
      success: true,
      cart: populatedUser.cart,
    });
  }
);

export const getCart = controllerWrapper("getCart", async (req, res) => {
  const userId = req.user._id;
  const user = await User.findById(userId);
  if (!user)
    return res.status(404).json({ success: false, message: "User not found" });
  res.status(200).json({ success: true, cart: user.cart });
});

// Update Cart
export const updateCart = controllerWrapper("updateCart", async (req, res) => {
  const { quantity, installation } = req.body;
  const { productId } = req.params;
  const userId = req.user._id;
  const user = await User.findById(userId);
  if (!user)
    return res.status(404).json({ success: false, message: "User not found" });

  const cartItemIndex = user.cart.findIndex(
    (item) =>
      (item.type === "product" || !item.type) &&
      item.product.toString() === productId
  );
  if (cartItemIndex === -1)
    return res.status(404).json({
      success: false,
      message: "Product not found in cart",
    });

  if (quantity !== undefined) user.cart[cartItemIndex].quantity = quantity;

  // Lets the customer tick fitting on or off from the cart, not only at the
  // moment they add the product. Re-checked against the product because the
  // seller may have withdrawn the service since it was added.
  if (installation !== undefined) {
    const product = await Product.findById(productId).select("installation");
    user.cart[cartItemIndex].installation =
      !!installation && !!product?.installation?.offered;
  }

  await user.save();
  res.status(200).json({ success: true, cart: user.cart });
});

export const removeFromCart = controllerWrapper(
  "removeFromCart",
  async (req, res) => {
    const { productId } = req.params;
    const userId = req.user._id;
    const user = await User.findById(userId);
    if (!user)
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    // Remove from cart logic here
    // Assuming you have a User model with a cart field
    user.cart = user.cart.filter((item) => {
      if (item.type === "collection") return true;
      return item.product.toString() !== productId;
    });
    await user.save();
    res.status(200).json({ success: true, cart: user.cart });
  }
);

// ── Price Suggestion ──
export const suggestPrice = controllerWrapper(
  "suggestPrice",
  async (req, res) => {
    const { productId } = req.params;
    const { suggestedPrice, reason, guestName } = req.body;

    const product = await Product.findById(productId);
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    product.suggestedPrices.push({
      user: req.user?._id || undefined,
      guestName: guestName || undefined,
      suggestedPrice,
      reason,
    });
    await product.save();

    res.status(201).json({ success: true, message: "Price suggestion submitted" });
  }
);

export const getPriceSuggestions = controllerWrapper(
  "getPriceSuggestions",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findById(productId, "suggestedPrices name price")
      .populate("suggestedPrices.user", "name email");
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    res.status(200).json({ success: true, data: product.suggestedPrices, currentPrice: product.price });
  }
);

export const reviewPriceSuggestion = controllerWrapper(
  "reviewPriceSuggestion",
  async (req, res) => {
    const { productId, suggestionId } = req.params;
    const { status, adminNote } = req.body;

    const product = await Product.findById(productId);
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    const suggestion = product.suggestedPrices.id(suggestionId);
    if (!suggestion)
      return res.status(404).json({ success: false, message: "Suggestion not found" });

    suggestion.status = status;
    suggestion.adminNote = adminNote;

    // If accepted, update product price
    if (status === "accepted") {
      product.price = suggestion.suggestedPrice;
    }

    await product.save();
    res.status(200).json({ success: true, suggestion });
  }
);

// ── Competitor Prices ──
export const addCompetitorPrice = controllerWrapper(
  "addCompetitorPrice",
  async (req, res) => {
    const { productId } = req.params;
    const { competitorName, competitorUrl, price, currency } = req.body;

    const product = await Product.findById(productId);
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    product.competitorPrices.push({
      competitorName,
      competitorUrl,
      price,
      currency: currency || "EGP",
      addedBy: req.user._id,
    });
    await product.save();

    res.status(201).json({ success: true, data: product.competitorPrices });
  }
);

export const getCompetitorPrices = controllerWrapper(
  "getCompetitorPrices",
  async (req, res) => {
    const { productId } = req.params;
    const product = await Product.findById(productId, "competitorPrices name price")
      .populate("competitorPrices.addedBy", "name");
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    res.status(200).json({
      success: true,
      currentPrice: product.price,
      competitors: product.competitorPrices,
    });
  }
);

export const updateCompetitorPrice = controllerWrapper(
  "updateCompetitorPrice",
  async (req, res) => {
    const { productId, competitorId } = req.params;
    const { competitorName, competitorUrl, price, currency } = req.body;

    const product = await Product.findById(productId);
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    const competitor = product.competitorPrices.id(competitorId);
    if (!competitor)
      return res.status(404).json({ success: false, message: "Competitor entry not found" });

    if (competitorName) competitor.competitorName = competitorName;
    if (competitorUrl !== undefined) competitor.competitorUrl = competitorUrl;
    if (price) competitor.price = price;
    if (currency) competitor.currency = currency;
    competitor.lastChecked = new Date();

    await product.save();
    res.status(200).json({ success: true, data: product.competitorPrices });
  }
);

export const deleteCompetitorPrice = controllerWrapper(
  "deleteCompetitorPrice",
  async (req, res) => {
    const { productId, competitorId } = req.params;

    const product = await Product.findById(productId);
    if (!product)
      return res.status(404).json({ success: false, message: "Product not found" });

    product.competitorPrices = product.competitorPrices.filter(
      (c) => c._id.toString() !== competitorId
    );
    await product.save();
    res.status(200).json({ success: true, message: "Competitor price removed" });
  }
);

/**
 * Which brands are actually on the shelves the visitor is looking at.
 *
 * The sidebar used to list every brand in the shop whatever was ticked above
 * it, so choosing Networking still offered a hundred brands that sell nothing
 * in Networking — a filter whose options mostly lead to an empty page is worse
 * than no filter, because each dead option costs a click to find out.
 *
 * Scoped to the same pooled set of categories the product list uses, through
 * the same helper, so the two cannot answer differently. Returns ids and
 * counts rather than whole brands: the sidebar already holds the brands, and
 * sending them again would be the same payload twice on every tick.
 *
 * A brand linked to one of these categories but holding nothing in it yet
 * comes back at count 0. That is a deliberate shelf an operator made, and a
 * brand page that exists should be reachable from the department it was filed
 * under even before the first product lands there.
 *
 * No selection means no scope — an empty list with `scoped: false`, which the
 * sidebar reads as "show them all" rather than as "show none".
 */
export const getBrandFacets = controllerWrapper(
  "getBrandFacets",
  async (req, res) => {
    const selected = [
      ...new Set(
        String(req.query.categoryIds ?? req.query.categoryId ?? "")
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean)
      ),
    ];

    if (!selected.length) {
      return res.status(200).json({ success: true, scoped: false, brands: [] });
    }

    const pool = (await pooledCategoryIds(selected)).filter((id) =>
      mongoose.Types.ObjectId.isValid(id)
    );
    if (!pool.length) {
      return res.status(200).json({ success: true, scoped: true, brands: [] });
    }
    const objectIds = pool.map((id) => new mongoose.Types.ObjectId(id));

    /*
      The audience clause is written out here rather than left to the schema.

      `Product.aggregate` runs no query middleware, so the hook that keeps an
      unpublished section out of every listing never fires — an aggregation
      that says nothing about `audience` quietly sees all of it. The listing
      beside this one gets the hook, so without this the brand list would offer
      brands whose products the page cannot show.

      Same rule as the listing: a selection inside the electronics branch is a
      visitor asking for that section, so the hiding comes off.
    */
    const match = { deleted: { $ne: true }, category: { $in: objectIds } };
    const inBranch = await Promise.all(selected.map((id) => isElectronicsCategory(id)));
    if (!inBranch.some(Boolean)) Object.assign(match, HIDE_ELECTRONICS);

    const [counted, linked] = await Promise.all([
      Product.aggregate([
        { $match: match },
        { $group: { _id: "$brand", count: { $sum: 1 } } },
        { $match: { _id: { $ne: null } } },
        { $match: { _id: { $ne: null } } },
      ]),
      Brand.find({ deleted: { $ne: true }, categories: { $in: objectIds } })
        .select("_id")
        .lean(),
    ]);

    const counts = new Map(counted.map((row) => [String(row._id), row.count]));
    for (const brand of linked) {
      const id = String(brand._id);
      if (!counts.has(id)) counts.set(id, 0);
    }

    res.status(200).json({
      success: true,
      scoped: true,
      brands: [...counts.entries()]
        .map(([brandId, count]) => ({ brandId, count }))
        .sort((a, b) => b.count - a.count),
    });
  }
);

/* ── stock gaps ─────────────────────────────────────────────────────── */

/*
  Products that are priced and unavailable.

  A shop with 1,022 of them across every department is not a shop with a
  stocking problem — it is an import that arrived without a stock column, and
  every one of those products reads "Out of Stock" to a customer who could have
  bought it. The script that fixes this lives in scripts/adjustPrices.mjs and
  wants a terminal and a database URL; this pair is the same thing behind a
  button, which is the difference between fixed and fixable.

  `audience` is named explicitly in both. The schema hook hides the unpublished
  section from any query that does not mention it, which is right for a
  storefront listing and wrong here: a count that excluded that branch would
  disagree with an updateMany, which the hook does not reach at all — and the
  screen would report a number it had not changed.
*/
const STOCK_GAP = {
  audience: ANY_AUDIENCE,
  deleted: { $ne: true },
  price: { $gt: 0 },
  $or: [{ stock: { $lte: 0 } }, { stock: { $exists: false } }],
};

/** How many are sitting there, and how many cannot be helped by a number. */
export const getStockGaps = controllerWrapper("getStockGaps", async (req, res) => {
  const [empty, unpriced, total] = await Promise.all([
    Product.countDocuments(STOCK_GAP),
    // A product with no price stays out of stock on purpose: availability is
    // read off `stock`, so stocking one would put it on sale for nothing.
    Product.countDocuments({
      audience: ANY_AUDIENCE,
      deleted: { $ne: true },
      $or: [{ price: { $lte: 0 } }, { price: { $exists: false } }],
    }),
    Product.countDocuments({ audience: ANY_AUDIENCE, deleted: { $ne: true } }),
  ]);

  res.status(200).json({ success: true, empty, unpriced, total });
});

/**
 * Give every priced product with no stock the same quantity.
 *
 * Only the ones at zero. A product somebody has counted — 7 of this, 3 of
 * that — keeps its figure, because a stock count somebody is keeping is not
 * this button's to flatten on the way past.
 */
export const restockEmpty = controllerWrapper("restockEmpty", async (req, res) => {
  const quantity = Number(req.body?.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) {
    return res.status(400).json({
      success: false,
      message: "Give a whole number of units between 1 and 100000.",
    });
  }

  const before = await Product.countDocuments(STOCK_GAP);
  const result = await Product.updateMany(STOCK_GAP, { $set: { stock: quantity } });

  logAudit(req, "product.restocked", "product", null, {
    quantity,
    matched: before,
    changed: result.modifiedCount,
  });

  res.status(200).json({
    success: true,
    changed: result.modifiedCount,
    quantity,
  });
});

/* ── repricing a department ─────────────────────────────────────────── */

/*
  The same job scripts/adjustPrices.mjs does, for one department, behind a
  button — with the same safety the script has, because that safety is the
  whole reason a price change is not as casual as a stock change.

  A percentage cannot be undone by arithmetic: down 12% does not cancel up 12%,
  and the rounding loses a little more each way. So every run writes down what
  the prices were before it touched them, and the undo replays those numbers.

  Capped at 1,000 products. Past that the sensible tool is the script, which
  chunks its writes and keeps its snapshot on disk where a person can read it.
*/
const REPRICE_CAP = 1000;

/*
  What counts as a percentage, in both directions.

  `-100` has to be excluded rather than merely bounded. It passes an
  `Math.abs(percent) > 100` test, gives a factor of exactly zero, and turns
  every price in the department into 0 — which in this shop does not read as
  "free", it reads as quote-only, so a mistyped minus would quietly convert a
  whole department and nothing would look broken until somebody noticed. The
  snapshot would get it back, but a guard is cheaper than an undo.

  Preview and apply share this so the two cannot disagree. They did: the
  preview accepted anything finite and drew totals for -500, and Apply then
  refused it with a 400 the button had given no warning about.
*/
const PERCENT_RULE = "Give a percentage above -100 and up to 100, and not zero.";
const isSanePercent = (percent) =>
  Number.isFinite(percent) && percent !== 0 && percent > -100 && percent <= 100;

/** Prices in a branch, rounded the way the script rounds them. */
const repricePlan = async (categoryId, percent) => {
  const pool = (await pooledCategoryIds([categoryId])).filter((id) =>
    mongoose.Types.ObjectId.isValid(id)
  );
  if (!pool.length) return null;

  const products = await Product.find({
    audience: ANY_AUDIENCE,
    deleted: { $ne: true },
    category: { $in: pool.map((id) => new mongoose.Types.ObjectId(id)) },
    price: { $gt: 0 },
  })
    .select("_id price")
    .lean();

  const factor = 1 + Number(percent) / 100;
  // Whole pounds, except under a pound where rounding to the pound would send
  // a quarter-pound component to zero. Same rule the script uses.
  const round = (value) => (value < 1 ? Math.round(value * 100) / 100 : Math.round(value));

  return products.map((p) => ({
    product: p._id,
    was: p.price,
    became: round(p.price * factor),
  }));
};

/** What a raise would do, before anybody presses anything. */
export const getRepricePreview = controllerWrapper(
  "getRepricePreview",
  async (req, res) => {
    const percent = Number(req.query.percent);
    if (!isSanePercent(percent)) {
      return res.status(400).json({ success: false, message: PERCENT_RULE });
    }
    const plan = await repricePlan(req.query.categoryId, percent);
    if (!plan) {
      return res.status(404).json({ success: false, message: "No such category." });
    }

    const pending = await PriceSnapshot.findOne({ undoneAt: { $exists: false } })
      .sort({ createdAt: -1 })
      .select("categoryName percent createdAt byName entries")
      .lean();

    res.status(200).json({
      success: true,
      count: plan.length,
      cap: REPRICE_CAP,
      before: plan.reduce((sum, e) => sum + e.was, 0),
      after: plan.reduce((sum, e) => sum + e.became, 0),
      // What the undo button would undo, if anything.
      last: pending
        ? {
            id: String(pending._id),
            categoryName: pending.categoryName,
            percent: pending.percent,
            count: pending.entries.length,
            at: pending.createdAt,
            by: pending.byName,
          }
        : null,
    });
  }
);

/** Move them, after writing down what they were. */
export const applyReprice = controllerWrapper("applyReprice", async (req, res) => {
  const percent = Number(req.body?.percent);
  if (!isSanePercent(percent)) {
    return res.status(400).json({ success: false, message: PERCENT_RULE });
  }

  const category = await Category.findById(req.body?.categoryId).select("name").lean();
  const plan = await repricePlan(req.body?.categoryId, percent);
  if (!plan || !category) {
    return res.status(404).json({ success: false, message: "No such category." });
  }
  if (!plan.length) {
    return res.status(400).json({ success: false, message: "Nothing priced in there." });
  }
  if (plan.length > REPRICE_CAP) {
    return res.status(400).json({
      success: false,
      message: `That is ${plan.length} products. This button stops at ${REPRICE_CAP} — use scripts/adjustPrices.mjs for a run that size.`,
    });
  }

  // Written first, and awaited, so a run that dies half way through still has
  // its before-image on disk. A snapshot saved afterwards would be missing for
  // exactly the run that needed it.
  const snapshot = await PriceSnapshot.create({
    categoryId: category._id,
    categoryName: category.name,
    percent,
    entries: plan,
    byName: req.user?.name || req.user?.email,
  });

  const result = await Product.bulkWrite(
    plan.map((e) => ({
      updateOne: { filter: { _id: e.product }, update: { $set: { price: e.became } } },
    })),
    { ordered: false }
  );

  logAudit(req, "product.repriced", "category", category._id, {
    percent,
    count: plan.length,
    changed: result.modifiedCount,
    snapshot: String(snapshot._id),
  });

  res.status(200).json({
    success: true,
    changed: result.modifiedCount,
    percent,
    categoryName: category.name,
  });
});

/** Put the last raise back, from the numbers it wrote down. */
export const undoReprice = controllerWrapper("undoReprice", async (req, res) => {
  const snapshot = await PriceSnapshot.findOne({ undoneAt: { $exists: false } })
    .sort({ createdAt: -1 });
  if (!snapshot) {
    return res.status(404).json({ success: false, message: "Nothing to undo." });
  }

  const result = await Product.bulkWrite(
    snapshot.entries.map((e) => ({
      updateOne: { filter: { _id: e.product }, update: { $set: { price: e.was } } },
    })),
    { ordered: false }
  );

  snapshot.undoneAt = new Date();
  await snapshot.save();

  logAudit(req, "product.reprice_undone", "category", snapshot.categoryId, {
    percent: snapshot.percent,
    restored: result.modifiedCount,
    snapshot: String(snapshot._id),
  });

  res.status(200).json({
    success: true,
    restored: result.modifiedCount,
    categoryName: snapshot.categoryName,
  });
});
