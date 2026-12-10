import assert from "node:assert/strict";
import { test } from "node:test";
import { databaseTarget } from "../utils/databaseTarget.js";
import { parseEnrichmentCsv } from "../utils/enrichmentCsv.js";
import { matchesPaymentAmount } from "../utils/paymentReconciliation.js";

test("deployed preview requires its own staging URI and explicit database", () => {
  const existing = { VERCEL_ENV: "preview", MONGO_URI: "mongodb://127.0.0.1/original" };
  assert.throws(() => databaseTarget(existing), { code: "MONGO_CONFIG_MISSING" });
  const staging = { ...existing, BELGMLA_DEPLOYMENT_ENV: "staging", BELGMLA_STAGING_DB_NAME: "belgmla_staging",
    STAGING_MONGO_URI: "mongodb://127.0.0.1/belgmla_staging" };
  assert.deepEqual(databaseTarget(staging), { uri: staging.STAGING_MONGO_URI, dbName: "belgmla_staging" });
  assert.throws(() => databaseTarget({ ...staging, STAGING_MONGO_URI: existing.MONGO_URI }), { code: "MONGO_CONFIG_MISSING" });
  assert.deepEqual(databaseTarget({ ...existing, VERCEL_ENV: "production" }), { uri: existing.MONGO_URI });
});

test("catalogue CSV respects UTF-8 BOM, Arabic, commas and rejects malformed columns", async () => {
  const header = "productId,field,value,source";
  const id = "507f1f77bcf86cd799439011";
  const [row] = await parseEnrichmentCsv(`\uFEFF${header}\r\n${id},nameAr,"كاميرا, شبكة",Vendor catalogue\r\n`);
  assert.equal(row.value, "كاميرا, شبكة");
  await assert.rejects(() => parseEnrichmentCsv(`${header}\n${id},nameAr,value`), { status: 400 });
  await assert.rejects(() => parseEnrichmentCsv("incorrect\nvalue"), { status: 400 });
});

test("reconciliation accepts only the exact total in integer EGP minor units", () => {
  assert.equal(matchesPaymentAmount(123.45, 12345, "egp"), true);
  assert.equal(matchesPaymentAmount(123.45, "12345", "EGP"), true);
  assert.equal(matchesPaymentAmount(123.45, 12344, "EGP"), false);
  assert.equal(matchesPaymentAmount(123.45, 12345, "USD"), false);
  assert.equal(matchesPaymentAmount(123.45, 12345.1, "EGP"), false);
});

test("verbal product lookup recognizes an exact catalogue name or SKU", async () => {
  const { catalogueSearch, productSearchClauses } = await import("../utils/catalogueSearch.js");
  const spoken = catalogueSearch("مواصفات ACME X7 4 Port Switch");
  assert(spoken.referenceExact.test("ACME X7 4 Port Switch"));
  assert(!spoken.referenceExact.test("ACME X70 4 Port Switch"));
  const category = productSearchClauses(catalogueSearch("Cables & Adapters"), [{_id:"fixture-category",name:"Cables & Adapters"}]);
  assert(category[0].$or.some(row => row.category?.$in.includes("fixture-category")));
  assert.equal(catalogueSearch("ضمان ACME X7").referenceExact, null);
});
