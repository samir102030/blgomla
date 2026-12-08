import { createHash } from "node:crypto";
import { Types } from "mongoose";
import Product from "../models/product.model.js";
import { ANY_AUDIENCE } from "./electronicsVisibility.js";

export const publicCatalogueFilter = { isActive: true, deleted: false, approvalStatus: "approved", audience: ANY_AUDIENCE };
export const indexedFields = "name nameAr sku category brand";
export const searchAttributes = ["sku", "name", "nameAr", "brand", "category"];

export function catalogueLabels(rows) {
  return new Map(rows.map(({ _id, name, nameAr }) => [String(_id), [name, nameAr].filter(Boolean).join(" ")]));
}

export function indexDocument(product, vocabulary) {
  const [categories, brands] = vocabulary;
  const document = {
    id: String(product._id), name: product.name ?? "", nameAr: product.nameAr ?? "", sku: product.sku ?? "",
    brand: brands.get(String(product.brand)) ?? "", category: categories.get(String(product.category)) ?? "",
  };
  return { ...document, fingerprint: createHash("sha256").update(JSON.stringify(document)).digest("hex") };
}

export function createMeiliClient({ origin, key, index, timeout = 300 }) {
  const url = new URL(origin);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || !/^[a-z0-9_-]{1,50}$/i.test(index)) {
    throw new Error("Invalid catalogue index configuration");
  }
  async function request(path, { method = "GET", body } = {}) {
    const response = await fetch(new URL(path, url), {
      method, redirect: "error", signal: AbortSignal.timeout(timeout),
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw Object.assign(new Error("Catalogue index request failed"), { statusCode: response.status });
    return response.json();
  }
  async function wait(task) {
    for (let attempt = 0; attempt < 240; attempt++) {
      const status = await request(`/tasks/${task.taskUid}`);
      if (status.status === "succeeded") return status;
      if (!["enqueued", "processing"].includes(status.status)) throw new Error("Catalogue index task failed");
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error("Catalogue index task timed out");
  }
  return { request, wait, index };
}

let retryAfter = 0;
export async function indexedCandidates(raw, search, vocabulary, timing) {
  if (process.env.CATALOGUE_SEARCH_ENGINE !== "meili" || Date.now() < retryAfter ||
      !search.tokens.length || search.model || search.referenceExact || search.technical.some(Boolean) ||
      Object.keys(search.intent.filters).length || search.intent.usages.length) return [];

  let hits;
  const requestDone = timing?.start("meili");
  try {
    const engine = createMeiliClient({
      origin: process.env.MEILI_URL, key: process.env.MEILI_SEARCH_KEY, index: process.env.MEILI_INDEX,
    });
    ({ hits } = await engine.request(`/indexes/${engine.index}/search`, {
      method: "POST",
      body: {
        q: String(raw).trim().slice(0, 160), limit: 80, matchingStrategy: "all",
        rankingScoreThreshold: 0.35, attributesToRetrieve: ["id", "fingerprint"],
      },
    }));
    if (!Array.isArray(hits)) throw new Error("Malformed candidate response");
  } catch {
    if (Date.now() >= retryAfter) console.warn(JSON.stringify({ event: "catalogue_index_fallback" }));
    retryAfter = Date.now() + 10_000;
    return [];
  } finally {
    requestDone?.();
  }

  const candidatesDone = timing?.start("candidate_retrieval");
  const expected = new Map(hits.filter(hit => /^[a-f0-9]{24}$/i.test(hit?.id ?? "") &&
    /^[a-f0-9]{64}$/.test(hit?.fingerprint ?? "")).map(hit => [hit.id.toLowerCase(), hit.fingerprint]));
  candidatesDone?.();
  if (!expected.size) return [];
  const verifyDone = timing?.start("candidate_verification");
  const rows = await Product.find({ ...publicCatalogueFilter, _id: { $in: [...expected.keys()] } }).select(indexedFields).lean();
  const labels = vocabulary.map(catalogueLabels);
  const current = new Map(rows.map(row => {
    const doc = indexDocument(row, labels);
    return [doc.id, doc.fingerprint];
  }));
  const verified = [...expected].flatMap(([id, fingerprint]) => current.get(id) === fingerprint ? [new Types.ObjectId(id)] : []);
  verifyDone?.();
  return verified;
}

export function mergeIndexedCatalogue(clauses, rank, candidates) {
  if (!candidates.length) return { clauses, rank };
  const position = { $indexOfArray: [candidates, "$_id"] };
  return {
    clauses: [{ $or: [{ $and: clauses }, { _id: { $in: candidates } }] }],
    rank: { $add: [rank, { $cond: [
      { $gte: [position, 0] },
      { $divide: [{ $subtract: [candidates.length, position] }, candidates.length] },
      0,
    ] }] },
  };
}
