import assert from "node:assert/strict";
import test from "node:test";
import { productDocumentStatus, productDocumentTarget } from "./product-document.mjs";

test("product documents preserve visible Arabic slugs and legacy ObjectIds", async () => {
  const target = { origin: "https://stage-api.example.test" };
  const paths = [];
  const fetchApi = async (url, options) => {
    paths.push(decodeURIComponent(url.pathname));
    assert.equal(options.method, "HEAD");
    assert.equal(options.redirect, "error");
    return { status: 200 };
  };
  const id = "835f847e1ae0b3fe7b899c9d";
  assert.equal(await productDocumentStatus(id, target, fetchApi), 200);
  assert.equal(await productDocumentStatus("كاميرا-اختبار", target, fetchApi), 200);
  assert.deepEqual(paths, [`/api/products/${id}`, "/api/products/slug/كاميرا-اختبار"]);
  assert.equal(await productDocumentStatus("Bad/Path", target, fetchApi), 404);
  assert.equal(paths.length, 2);
});

test("only an upstream 404 becomes a missing document", async () => {
  const target = { origin: "https://stage-api.example.test" };
  assert.equal(await productDocumentStatus("missing-slug", target, async () => ({ status: 404 })), 404);
  for (const status of [401, 403, 429, 500, 503]) {
    assert.equal(await productDocumentStatus("camera", target, async () => ({ status })), 503);
  }
  assert.equal(await productDocumentStatus("camera", target, async () => { throw new Error("outage"); }), 503);
});

test("preview refuses production fallback and accepts its explicit protected API", () => {
  assert.equal(productDocumentTarget({ VERCEL_ENV: "preview" }), null);
  assert.equal(productDocumentTarget({ VERCEL_ENV: "preview", BELGMLA_DEPLOYMENT_ENV: "staging",
    BELGMLA_STAGING_API_ORIGIN: "https://blgomla-api.vercel.app" }), null);
  const origin = "https://stage-api.example.test";
  assert.deepEqual(productDocumentTarget({ VERCEL_ENV: "preview", BELGMLA_DEPLOYMENT_ENV: "staging",
    BELGMLA_STAGING_API_ORIGIN: origin }), { origin, bypass: undefined });
});
