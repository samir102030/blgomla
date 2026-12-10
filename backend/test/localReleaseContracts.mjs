import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import mongoose from "mongoose";
import Stripe from "stripe";
import { generateSync } from "otplib";
import { mock } from "node:test";
import { runRemainingContracts } from "./remainingContracts.mjs";

const port = Number(process.argv[2]);
assert(Number.isInteger(port) && port >= 1024 && port <= 65535);
assert(Object.keys(process.env).every(key => ["PATH", "NODE_ENV", "PWD", "SHLVL", "_"].includes(key)),
  "Run with env -i PATH=... NODE_ENV=test and a local MongoDB port");
assert(!existsSync(".env"), "Run in a directory without a .env file");

const id = randomUUID().replaceAll("-", "");
const database = `belgmla_staging_rc3_${id}`;
const uri = `mongodb://127.0.0.1:${port}/${database}?directConnection=true`;
const stagingOrigin = "https://frontend.belgmla-test.example";
const stripeSecret = randomUUID();
const paymobSecret = randomUUID();
Object.assign(process.env, {
  BELGMLA_DEPLOYMENT_ENV: "staging", BELGMLA_STAGING_DB_NAME: database, STAGING_MONGO_URI: uri,
  BELGMLA_STAGING_FRONTEND_ORIGIN: stagingOrigin,
  JWT_SECRET: randomUUID(), JWT_REFRESH_SECRET: randomUUID(),
  STRIPE_SECRET_KEY: "sk_test_synthetic_local",
  ACCURATE_API_URL: "https://accurate.rc4.test/graphql", UPLOAD_MAX_MB: "0.02",
  STRIPE_WEBHOOK_SECRET: stripeSecret, PAYMOB_HMAC_SECRET: paymobSecret,
});
const fetchLocal = globalThis.fetch;
const fixtureOutbound = new Map();
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "127.0.0.1") {
    const handler = fixtureOutbound.get(url.hostname);
    assert(handler, "External network is unavailable in this test");
    return handler(url, init);
  }
  return fetchLocal(input, init);
};

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/user.model.js");
const { default: Product } = await import("../models/product.model.js");
const { default: Store } = await import("../models/store.model.js");
const { default: Category } = await import("../models/category.model.js");
const { default: Order } = await import("../models/order.model.js");
const { default: Coupon } = await import("../models/coupon.model.js");
const { default: Notification } = await import("../models/notification.model.js");
const { default: Role } = await import("../models/role.model.js");
const { MongoRateLimitStore } = await import("../utils/rateLimitStore.js");
const { default: XLSX } = await import("../utils/xlsxCompat.js");
const { parseProductExcel } = await import("../utils/excelTemplate.js");
const api = app.listen(0, "127.0.0.1");
await once(api, "listening");
const origin = `http://127.0.0.1:${api.address().port}`;
const rows = [];
const sessions = {};

async function request(method, path, { actor, data, raw, headers = {}, signal = AbortSignal.timeout(10_000) } = {}) {
  if (actor) headers = { Cookie: sessions[actor], ...headers };
  const body = raw ?? (data instanceof FormData || data === undefined ? data : JSON.stringify(data));
  if ((raw ?? data) !== undefined && !(data instanceof FormData)) headers = { "Content-Type": "application/json", ...headers };
  const res = await fetch(origin + path, { method, headers, body, signal });
  const bytes = Buffer.from(await res.arrayBuffer());
  const value = res.headers.get("content-type")?.includes("application/json") ? JSON.parse(bytes.toString()) : null;
  return { res, bytes, value };
}

async function check(label, method, contract, path, expected, options, verify) {
  try {
    const response = await request(method, path, options);
    assert.equal(response.res.status, expected, response.value?.message ?? response.value?.error);
    await verify?.(response);
    rows.push({ label, method, path: contract, status: response.res.status, result: "PASS" });
    return response;
  } catch (error) {
    rows.push({ label, method, path: contract, expected, result: "FAIL", detail: error.message });
    return {};
  }
}

async function fixtureLogin(actor, user, password) {
  const { res, value } = await request("POST", "/api/users/login", { data: { email: user.email, password } });
  assert.equal(res.status, 200, value?.message);
  const cookies = res.headers.getSetCookie();
  assert(cookies.some(value => value.startsWith("accessToken=")));
  for (const cookie of cookies) {
    assert(!/;\s*Domain=/i.test(cookie));
    assert.match(cookie, /; HttpOnly/i);
  }
  sessions[actor] = cookies.map(value => value.split(";")[0]).join("; ");
}

const rejected = ({ value }) => assert.equal(value?.success, false);
const valid = ({ value }) => assert.equal(value?.success, true);
const route = (label, method, contract, expected, options, verify) => check(label, method, contract, contract, expected, options, verify);
const mongoId = () => new mongoose.Types.ObjectId();

try {
  const ready = await request("GET", "/api/v1/ready");
  assert.equal(ready.res.status, 200);
  assert.equal(mongoose.connection.db.databaseName, database);
  await mongoose.connection.db.collection("ratelimithits").createIndex({ key: 1 }, { unique: true });
  const counter = new MongoRateLimitStore({ prefix: "fixture" });
  const hits = await Promise.all(Array.from({ length: 12 }, () => counter.increment("same-window")));
  assert.deepEqual(hits.map(hit => hit.totalHits).sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 1));
  rows.push({ label: "concurrent opening of Mongo rate-limit window counts every request", method: "DB", path: "RateLimitHit", result: "PASS" });

  const password = `Test-${randomUUID()}-1!`;
  const actors = {};
  await Role.create({ key: "fixture_staff", name: "Restricted fixture staff", permissions: ["dashboard.view", "analytics.view"] });
  for (const [actor, role] of [["owner", "customer"], ["other", "customer"], ["admin", "super_admin"],
    ["vendor", "store"], ["vendorB", "store"], ["restricted", "fixture_staff"]]) {
    actors[actor] = await User.create({
      name: `RC3 ${actor}`, email: `${actor}@example.test`, password, active: true, isVerified: true, role,
    });
    await fixtureLogin(actor, actors[actor], password);
  }
  const store = await Store.create({
    owner: actors.vendor._id, name: "RC3 Fixture Shop", status: "approved", businessName: "RC3 Shop",
    businessType: "individual", legalEntityType: "other", licenseNumber: "RC3-TEST", companyName: "RC3 Shop",
    companyAddress: "Fixture", issueDate: "2025-01-01", expiryDate: "2030-01-01",
    contactPersonName: "RC3 Vendor", address: "Fixture", city: "Cairo", governorate: "Cairo",
    termsAccepted: true, privacyPolicyAccepted: true,
  });
  const category = await Category.create({ name: "RC3 Fixtures", nameAr: "قسم تجريبي" });
  const { _id, slug, owner, ...storeFields } = store.toObject();
  const otherStore = await Store.create({
    ...storeFields, owner: actors.vendorB._id, name: "Second RC3 Fixture Shop", licenseNumber: "RC3-TEST-B",
  });
  const product = await Product.create({
    name: "RC3 Fixture Camera", nameAr: "كاميرا تجريبية", sku: "RC3-TEST-CAM", store: store._id,
    category: category._id, price: 500, stock: 2, isActive: true, deleted: false, approvalStatus: "approved",
  });
  const pid = product.id;
  const missing = String(mongoId());

  await route("exact staging CORS origin", "OPTIONS", "/api/users/profile", 204, {
    headers: { Origin: stagingOrigin, "Access-Control-Request-Method": "PUT" },
  }, ({ res }) => assert.equal(res.headers.get("access-control-allow-origin"), stagingOrigin));
  await route("production origin denied by staging", "OPTIONS", "/api/users/profile", 403, {
    headers: { Origin: "https://www.belgmla.com", "Access-Control-Request-Method": "PUT" },
  }, ({ res }) => assert.equal(res.headers.get("access-control-allow-origin"), null));

  await route("signup rejects missing fields", "POST", "/api/users/signup", 400, { data: {} });
  await route("forgot password rejects missing email", "POST", "/api/users/forgotPassword", 400, { data: {} });
  await check("reset requires valid password", "POST", "/api/users/resetPassword/:token", "/api/users/resetPassword/test", 400, { data: {} });
  await route("verification rejects empty identity", "PUT", "/api/users/verifyEmail", 400, { data: {} }, rejected);
  await route("resend rejects empty identity", "POST", "/api/users/generateVerificationCode", 400, { data: {} }, rejected);
  await route("refresh requires valid cookie", "POST", "/api/users/refresh", 401);
  await route("refresh issues access cookie", "POST", "/api/users/refresh", 200, { actor: "owner" }, ({ res }) => {
    assert(res.headers.getSetCookie().some(value => value.startsWith("accessToken=")));
  });
  await route("profile updates allowed fields only", "PUT", "/api/users/profile", 200, {
    actor: "owner", data: { name: "Fixture Updated", role: "super_admin" },
  }, async ({ value }) => {
    assert.equal(value.user.name, "Fixture Updated");
    assert.equal((await User.findById(actors.owner._id)).role, "customer");
  });
  await route("wrong password leaves account unchanged", "PUT", "/api/users/changePassword", 400, {
    actor: "owner", data: { currentPassword: "Incorrect", newPassword: "Valid-test-password-1!" },
  }, rejected);
  await route("restricted staff reads authorized analytics", "GET", "/api/analytics/inventory-alerts", 200, { actor: "restricted" }, valid);
  await route("restricted staff cannot request payment analytics", "GET", "/api/analytics/payments", 403, { actor: "restricted" });
  await route("restricted staff cannot reset store data", "GET", "/api/data-reset/sections", 403, { actor: "restricted" });
  await route("2FA setup returns a local QR without enabling it", "POST", "/api/users/2fa/setup", 200, { actor: "owner" }, async ({ value }) => {
    assert.match(value.qrCodeDataUrl, /^data:image\/png/);
    assert.equal((await User.findById(actors.owner._id)).twoFactorEnabled, false);
  });
  await route("2FA enable requires a code", "POST", "/api/users/2fa/enable", 400, { actor: "owner", data: {} }, rejected);
  await route("2FA disable requires credentials", "POST", "/api/users/2fa/disable", 400, { actor: "owner", data: {} }, rejected);
  await route("2FA recovery is unavailable before enable", "POST", "/api/users/2fa/recovery-codes", 400, { actor: "owner", data: {} }, rejected);
  const enrollment = await request("POST", "/api/users/2fa/setup", { actor: "owner" });
  assert.equal(enrollment.res.status, 200);
  const totp = generateSync({ secret: enrollment.value.secret });
  await route("2FA enables with the local authenticator code", "POST", "/api/users/2fa/enable", 200,
    { actor: "owner", data: { code: totp } }, async () => {
      assert.equal((await User.findById(actors.owner._id)).twoFactorEnabled, true);
    });
  await route("2FA disables with password and current code", "POST", "/api/users/2fa/disable", 200,
    { actor: "owner", data: { password, code: totp } }, async () => {
      assert.equal((await User.findById(actors.owner._id)).twoFactorEnabled, false);
    });
  assert.equal((await request("GET", "/api/users/profile", { actor: "owner" })).res.status, 401);
  await fixtureLogin("owner", actors.owner, password);
  await route("account deletion requires current password", "DELETE", "/api/users/me/account", 400, {
    actor: "owner", data: {},
  }, async response => {
    rejected(response);
    assert.equal((await User.findById(actors.owner._id)).active, true);
  });
  await check("favorite persists on own account", "POST", "/api/users/loveProduct/:productId", `/api/users/loveProduct/${pid}`, 200,
    { actor: "owner" }, async () => assert((await User.findById(actors.owner._id)).love.some(value => String(value) === pid)));
  await check("favorite toggle removes own entry", "PUT", "/api/users/loveProduct/:productId", `/api/users/loveProduct/${pid}`, 200,
    { actor: "owner" }, async () => assert(!(await User.findById(actors.owner._id)).love.some(value => String(value) === pid)));

  for (const [method, suffix] of [
    ["PUT", "/:userId"], ["DELETE", "/:userId"], ["DELETE", "/usersFinalDelete/:userId"],
    ["PUT", "/changeRole/:userId"], ["PUT", "/categoryScope/:userId"],
    ["PUT", "/activateUser/:userId"], ["PUT", "/deactivateUser/:userId"], ["PUT", "/restoreUser/:userId"],
  ]) {
    const path = "/api/users" + suffix;
    await check("customer cannot manage another account", method, path, path.replace(":userId", actors.other.id), 403,
      { actor: "owner", data: {} });
  }
  await route("customer cannot create privileged staff", "POST", "/api/users/staff", 403, { actor: "owner", data: {} });
  for (const suffix of ["statistics", "dashboard", "products", "orders", "comments"]) {
    const base = "/api/stores/:id/" + suffix;
    await check("shop owner cannot read another store", "GET", base, base.replace(":id", otherStore.id), 404,
      { actor: "vendor" });
  }
  await Product.updateOne({ _id: pid }, { $push: { reviews: { $each: [
    { user: actors.owner._id, rating: 5, comment: "Visible local review" },
    { user: actors.other._id, rating: 4, comment: "Hidden local review", isVisible: false },
  ] } } });
  await check("shop owner reads only visible comments from own products", "GET", "/api/stores/:id/comments",
    `/api/stores/${store.id}/comments?limit=1`, 200, { actor: "vendor" }, ({ value }) => {
      assert.equal(value.comments.length, 1);
      assert.equal(value.comments[0].productId, pid);
      assert.equal(value.comments[0].comment, "Visible local review");
      assert(!("user" in value.comments[0]));
    });
  await route("shop owner sees own statistics", "GET", "/api/stores/statistics", 200,
    { actor: "vendor" }, valid);
  for (const action of ["approve", "reject", "suspend", "status", "safeDelete", "restore"]) {
    const base = "/api/stores/vendors/:vendorId/" + action;
    await check("vendor cannot administer another vendor", "PUT", base, base.replace(":vendorId", actors.vendorB.id),
      403, { actor: "vendor", data: {} });
  }
  const staffOnly = [
    ["GET", "/api/roles/assignable"], ["GET", "/api/roles/permissions"], ["POST", "/api/roles"],
    ["PUT", "/api/roles/:key"], ["DELETE", "/api/roles/:key"],
    ["GET", "/api/stock-alerts"], ["POST", "/api/brands"], ["PUT", "/api/brands/:brandId"],
    ["DELETE", "/api/brands/:brandId"], ["PUT", "/api/brands/delete/:brandId"], ["PUT", "/api/brands/restore/:brandId"],
    ["PUT", "/api/brands/setBrandToProduct/:productId"],
    ["GET", "/api/categories/bulk-template"], ["POST", "/api/categories/bulk-upload"],
    ["POST", "/api/categories/audit/fill-images"], ["POST", "/api/categories/audit/hide-empty"],
    ["POST", "/api/categories"], ["PUT", "/api/categories/:categoryId"], ["DELETE", "/api/categories/:categoryId"],
    ["PUT", "/api/categories/safeDelete/:categoryId"], ["PUT", "/api/categories/restore/:categoryId"],
    ["PUT", "/api/categories/setCategoryToProduct/:productId"], ["POST", "/api/categories/:categoryId/move-products"],
    ["GET", "/api/students/admin/settings"], ["PUT", "/api/students/admin/settings"],
    ["POST", "/api/students/admin/domains"], ["PATCH", "/api/students/admin/domains/:domainId"],
    ["DELETE", "/api/students/admin/domains/:domainId"], ["GET", "/api/students/admin/members"],
    ["PATCH", "/api/students/admin/members/:id"], ["GET", "/api/students/admin/stats"],
    ["GET", "/api/students/admin/catalog/categories/bulk-template"], ["POST", "/api/students/admin/catalog/categories/bulk-upload"],
    ["GET", "/api/students/admin/catalog/products/bulk-template"], ["GET", "/api/students/admin/catalog/products/export"],
    ["POST", "/api/students/admin/catalog/products/bulk-upload"], ["POST", "/api/students/admin/catalog/purge"],
    ["POST", "/api/students/admin/catalog/categories"], ["GET", "/api/students/admin/catalog/categories"],
    ["DELETE", "/api/students/admin/catalog/categories/:id"], ["PATCH", "/api/students/admin/catalog/categories/:id"],
    ["POST", "/api/students/admin/catalog/products"], ["GET", "/api/students/admin/catalog/products"],
    ["DELETE", "/api/students/admin/catalog/products/:id"], ["PATCH", "/api/students/admin/catalog/products/:id"],
    ["GET", "/api/students/admin/catalog/products/:id"], ["POST", "/api/students/admin/maintenance"],
    ["PUT", "/api/returns/:id/status"], ["POST", "/api/notifications/admin/create"],
    ["PUT", "/api/users/adminTime/:userId"], ["PUT", "/api/users/adminTimeEnd/:userId"],
    ["PUT", "/api/stores/:id"], ["DELETE", "/api/stores/:id"],
    ["PUT", "/api/stores/:id/safeDelete"], ["PUT", "/api/stores/:id/restore"],
    ["PUT", "/api/stores/:id/activate"], ["PUT", "/api/stores/:id/deactivate"],
    ["GET", "/api/reviews"], ["POST", "/api/reviews/:productId/:reviewId/request-hide"],
    ["POST", "/api/reviews/:productId/:reviewId/request-delete"], ["POST", "/api/reviews/:productId/:reviewId/request-unhide"],
    ["GET", "/api/reviews/requests/vendor/my-requests"], ["PUT", "/api/reviews/:productId/requests/:requestId/approve"],
    ["PUT", "/api/reviews/:productId/requests/:requestId/reject"], ["PUT", "/api/reviews/:productId/:reviewId/visibility"],
    ["DELETE", "/api/reviews/:productId/:reviewId"],
    ["GET", "/api/collections/vendor/my-collections"], ["POST", "/api/collections"], ["PUT", "/api/collections/:id"],
    ["DELETE", "/api/collections/:id"],
    ["POST", "/api/advertisements"], ["GET", "/api/advertisements"], ["GET", "/api/advertisements/:advertisementId"],
    ["PUT", "/api/advertisements/:advertisementId"], ["DELETE", "/api/advertisements/:advertisementId"],
    ["GET", "/api/payouts/preview"], ["POST", "/api/payouts"], ["POST", "/api/payouts/:id/mark-paid"],
    ["POST", "/api/payouts/:id/cancel"], ["PUT", "/api/payouts/my-details"], ["GET", "/api/payouts/:id"],
    ["POST", "/api/chat/admin/merge-duplicate-generals"],
    ["POST", "/api/hero-slides"], ["PUT", "/api/hero-slides/reorder"], ["POST", "/api/hero-slides/seed-defaults"],
    ["PUT", "/api/hero-slides/:slideId"], ["DELETE", "/api/hero-slides/:slideId"],
    ["POST", "/api/installation-services"], ["PUT", "/api/installation-services/reorder"],
    ["POST", "/api/installation-services/seed-defaults"], ["PUT", "/api/installation-services/:serviceId"],
    ["DELETE", "/api/installation-services/:serviceId"],
    ["GET", "/api/quotations/:quotationId"], ["GET", "/api/quotations/:quotationId/pdf"],
    ["PUT", "/api/quotations/:quotationId"], ["DELETE", "/api/quotations/:quotationId"],
    ["GET", "/api/paymob-channels"], ["POST", "/api/paymob-channels"], ["PUT", "/api/paymob-channels/:id"],
    ["PATCH", "/api/paymob-channels/:id/active"], ["DELETE", "/api/paymob-channels/:id"],
    ["GET", "/api/contact"], ["PATCH", "/api/contact/:id"],
    ["GET", "/api/brand-requests/:requestId"], ["POST", "/api/brand-requests/:requestId/approve"],
    ["POST", "/api/brand-requests/:requestId/reject"],
    ["GET", "/api/category-requests/:requestId"], ["POST", "/api/category-requests/:requestId/approve"],
    ["POST", "/api/category-requests/:requestId/reject"],
    ["POST", "/api/mosaic-cards"], ["PUT", "/api/mosaic-cards/:mosaicCardId"], ["DELETE", "/api/mosaic-cards/:mosaicCardId"],
    ["PUT", "/api/layouts/:page"], ["POST", "/api/layouts/:page/reset"],
    ["PUT", "/api/site-mode/admin"], ["GET", "/api/site-mode/admin/subscribers"], ["GET", "/api/subscribers"],
    ["GET", "/api/data-reset/sections"], ["POST", "/api/data-reset/sections/:key"],
  ];
  for (const [method, contract] of staffOnly) {
    await check("shopper is denied by administrative permission gate", method, contract,
      contract.replace(/:\w+/g, missing), 403, { actor: "owner", data: method === "GET" ? undefined : {} });
  }
  await route("push endpoint stays unavailable without its provider keys", "GET", "/api/notifications/push-key", 503,
    { actor: "owner" }, rejected);
  await route("push subscription requires keys", "POST", "/api/notifications/push-subscribe", 400,
    { actor: "owner", data: {} }, rejected);
  await route("notification preferences are saved for the caller", "PUT", "/api/notifications/preferences", 200,
    { actor: "owner", data: { pushNotifications: false } }, ({ value }) => {
      assert.equal(value.preferences.user, actors.owner.id);
      assert.equal(value.preferences.pushNotifications, false);
    });
  const notification = await Notification.create({ user: actors.owner._id, title: "RC3 Owner Only", message: "Local fixture" });
  const notice = "/api/notifications/" + notification.id;
  await check("other customer cannot read a private notification", "GET", "/api/notifications/:id", notice, 404, { actor: "other" });
  await check("owner reads private notification", "GET", "/api/notifications/:id", notice, 200,
    { actor: "owner" }, ({ value }) => assert(JSON.stringify(value).includes(notification.id)));
  await check("other customer cannot change private notification", "PUT", "/api/notifications/:id/read",
    notice + "/read", 404, { actor: "other" });
  await check("owner can mark private notification read", "PUT", "/api/notifications/:id/read",
    notice + "/read", 200, { actor: "owner" }, async () => assert.equal((await Notification.findById(notification.id)).read, true));
  await check("other customer cannot delete private notification", "DELETE", "/api/notifications/:id", notice, 404, { actor: "other" });
  await check("owner soft-deletes private notification", "DELETE", "/api/notifications/:id", notice, 200,
    { actor: "owner" }, async () => assert.equal((await Notification.findById(notification.id)).deleted, true));
  const unread = await Notification.create({ user: actors.other._id, title: "Other customer's alert", message: "Local fixture" });
  await route("mark-all only affects the signed-in owner", "PUT", "/api/notifications/mark-all-read", 200,
    { actor: "owner" }, async () => assert.equal((await Notification.findById(unread.id)).read, false));
  const conversation = await route("customer opens owned support conversation", "POST", "/api/chat/conversations", 200,
    { actor: "owner", data: { type: "general" } }, ({ value }) => assert(value._id));
  const thread = "/api/chat/conversations/" + conversation.value._id;
  for (const [method, endpoint] of [["GET", "/messages"], ["POST", "/messages"], ["PUT", "/read"]]) {
    await check("other customer cannot access the support conversation", method,
      "/api/chat/conversations/:conversationId" + endpoint, thread + endpoint, 403,
      { actor: "other", data: method === "POST" ? { content: "Local unauthorized fixture" } : undefined });
  }
  await check("owner can save message in their own support conversation", "POST",
    "/api/chat/conversations/:conversationId/messages", thread + "/messages", 201,
    { actor: "owner", data: { content: "RC3 local support message" } },
    ({ value }) => assert(JSON.stringify(value).includes("RC3 local support message")));

  await route("by-ids treats a missing list as empty", "POST", "/api/products/by-ids", 200, { data: {} }, ({ value }) => assert.deepEqual(value.data, []));
  await route("by-ids returns requested public item", "POST", "/api/products/by-ids", 200, { data: { ids: [pid, missing] } }, ({ value }) => {
    assert.equal(value.data.length, 1);
    assert.equal(value.data[0]._id, pid);
  });
  for (const [method, path] of [
    ["POST", "/api/products/audit/restock"], ["POST", "/api/products/audit/reprice"],
    ["POST", "/api/products/audit/reprice/undo"], ["PUT", "/api/products/bulk-update"],
    ["POST", "/api/products/sales/clear"], ["POST", "/api/products"],
  ]) {
    await route("customer cannot write catalogue or inventory", method, path, 403, { actor: "owner", data: {} });
  }
  for (const action of ["approve", "reject", "price-suggestions"]) {
    const method = action === "price-suggestions" ? "GET" : "POST";
    await check("customer cannot access product approval", method, `/api/products/:productId/${action}`,
      `/api/products/${pid}/${action}`, 403, { actor: "owner", data: method === "POST" ? {} : undefined });
  }
  const baseCoupon = "/api/coupons";
  const draft = { code: "RC3LOCAL10", storeId: store.id, discountType: "percentage", discountValue: 10,
    startDate: new Date(Date.now() - 60_000), endDate: new Date(Date.now() + 3_600_000), isPublic: false };
  const created = await route("admin creates store coupon with correct rules", "POST", baseCoupon, 201, {
    actor: "admin", data: draft,
  }, valid);
  const coupon = await Coupon.findOne({ code: draft.code }).lean();
  assert(coupon && created.res);
  const cid = String(coupon._id);
  const couponPath = baseCoupon + "/" + cid;
  for (const [contract, path] of [
    ["/code/:code", "/code/" + draft.code], ["/store/:storeId", "/store/" + store.id], ["/:couponId", "/" + cid],
  ]) {
    await check("admin reads coupon for the intended store", "GET", baseCoupon + contract, baseCoupon + path, 200,
      { actor: "admin" }, ({ value }) => assert(JSON.stringify(value).includes(cid)));
    await check("shopper cannot enumerate private coupon", "GET", baseCoupon + contract, baseCoupon + path, 403, { actor: "owner" });
  }
  await check("administrator changes coupon and persists value", "PUT", baseCoupon + "/:couponId", couponPath, 200, {
    actor: "admin", data: { discountValue: 15 },
  }, async () => assert.equal((await Coupon.findById(cid)).discountValue, 15));
  await route("shopper validates known coupon only", "POST", baseCoupon + "/validate", 200, {
    actor: "owner", data: { code: draft.code, cartItems: [{ product: pid, quantity: 1 }], subtotal: 500 },
  }, valid);
  await check("coupon toggle is reflected in stored policy", "PATCH", baseCoupon + "/:couponId/toggle", couponPath + "/toggle",
    200, { actor: "admin" }, async () => assert.equal((await Coupon.findById(cid)).isActive, false));
  await check("coupon admin delete removes fixture", "DELETE", baseCoupon + "/:couponId", couponPath, 200,
    { actor: "admin" }, async () => assert.equal(await Coupon.exists({ _id: cid }), null));

  const template = await route("bulk template downloads an actual workbook", "GET", "/api/bulk-products/template", 200, {
    actor: "admin",
  }, async ({ bytes }) => {
    assert.match((await XLSX.read(bytes)).SheetNames[0], /Products/);
  });
  await route("export preserves fixture SKU and Arabic name", "GET", "/api/bulk-products/export", 200,
    { actor: "admin" }, async ({ bytes }) => {
      const products = await parseProductExcel(bytes, "full");
      assert(products.some(value => value.sku === product.sku && value.nameAr === product.nameAr));
    });
  await route("customer cannot export catalog records", "GET", "/api/bulk-products/export", 403, { actor: "owner" });
  await route("bulk upload requires worksheet file", "POST", "/api/bulk-products/upload", 400,
    { actor: "admin", data: new FormData() }, rejected);
  assert(template.bytes);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([{
    "Product Name": "RC3 Imported Camera", "Arabic Name": "كاميرا مستوردة", SKU: "RC3-IMPORTED",
    Price: 350, Stock: 3, "Category Name": category.name,
  }]), "Products");
  const upload = new FormData();
  upload.append("file", new Blob([await XLSX.write(workbook)], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }), "fixture.xlsx");
  upload.append("storeId", store.id);
  await route("bulk import writes own synthetic SKU and stock", "POST", "/api/bulk-products/upload", 200,
    { actor: "admin", data: upload }, async () => {
      const row = await Product.findOne({ sku: "RC3-IMPORTED" });
      assert.equal(row?.nameAr, "كاميرا مستوردة");
      assert.equal(row?.stock, 3);
      assert.equal(String(row?.store), store.id);
    });
  await route("shipping settings are admin-only", "PUT", "/api/shipping", 403, { actor: "owner", data: {} });

  const orderFields = {
    user: actors.owner._id, store: store._id, orderItems: [{ product: product._id, quantity: 1, price: 500 }],
    shippingAddress: mongoId(), itemsPrice: 500, totalPrice: 500, isPaid: false,
  };
  const stripeOrder = await Order.create({ ...orderFields, paymentMethod: "stripe" });
  const paymobOrder = await Order.create({ ...orderFields, paymentMethod: "paymob", paymobOrderReferences: ["100001"] });
  const legacyPaymob = await Order.create({ ...orderFields, paymentMethod: "paymob" });
  const codOrder = await Order.create({ ...orderFields, paymentMethod: "cod" });
  const stripe = new Stripe("sk_test_signing_helper");
  function stripeEvent(amount = 50000, currency = "egp", orderId = stripeOrder.id) {
    const raw = JSON.stringify({ type: "payment_intent.succeeded", data: { object: {
      id: "pi_rc3_local", amount_received: amount, currency, metadata: { orderId },
    } } }, null, 2);
    return { raw, headers: { "Stripe-Signature": stripe.webhooks.generateTestHeaderString({ payload: raw, secret: stripeSecret }) } };
  }
  const stripePath = "/api/payments/webhook/stripe";
  const paymobPath = "/api/payments/webhook/paymob";
  await route("Stripe signed raw payload rejects wrong amount", "POST", stripePath, 409, stripeEvent(49999));
  await route("Stripe signed raw payload rejects wrong currency", "POST", stripePath, 409, stripeEvent(50000, "usd"));
  await route("Stripe receipt cannot settle COD order", "POST", stripePath, 409, stripeEvent(50000, "egp", codOrder.id));
  await Promise.all([1, 2, 3].map(() =>
    route("Stripe replay acknowledges one local settlement", "POST", stripePath, 200, stripeEvent(), ({ value }) => assert(value.received))));
  const settled = await Order.findById(stripeOrder.id);
  assert.equal(settled.paymentResult.id, "pi_rc3_local");
  assert.equal(settled.statusTimeline.filter(event => event.status === "paid").length, 1);

  function paymobEvent(orderId = paymobOrder.id, amount = 50000) {
    const obj = { amount_cents: amount, created_at: "2026-12-08T08:00:00Z", currency: "EGP", error_occured: false,
      has_parent_transaction: false, id: 903, integration_id: 402, is_3d_secure: true, is_auth: false,
      is_capture: true, is_refunded: false, is_standalone_payment: true, is_voided: false,
      order: { id: 100001, merchant_order_id: orderId }, owner: 777, pending: false,
      source_data: { pan: "1234", sub_type: "MasterCard", type: "card" }, success: true };
    const canonical = `${amount}2026-12-08T08:00:00ZEGPfalsefalse903402truefalsetruefalsetruefalse100001777false1234MasterCardcardtrue`;
    return { data: { obj, hmac: createHmac("sha512", paymobSecret).update(canonical).digest("hex") } };
  }
  await route("Paymob rejects missing signature", "POST", paymobPath, 401, { data: {} });
  await route("Paymob verifies amount", "POST", paymobPath, 409, paymobEvent(paymobOrder.id, 49999));
  await route("Paymob requires stored provider order binding", "POST", paymobPath, 409, paymobEvent(legacyPaymob.id));
  await Promise.all([1, 2].map(() =>
    route("Paymob replay acknowledges one local settlement", "POST", paymobPath, 200, paymobEvent(), ({ value }) => assert(value.received))));
  const paidPaymob = await Order.findById(paymobOrder.id);
  assert.equal(paidPaymob.paymentResult.id, "903");
  assert.equal(paidPaymob.statusTimeline.filter(event => event.status === "paid").length, 1);
  assert.equal((await Order.findById(legacyPaymob.id)).isPaid, false);
  assert.equal((await Order.findById(codOrder.id)).isPaid, false);
  for (const provider of ["tabby", "tamara"]) {
    await route(`${provider} remains closed without credentials`, "POST", `/api/payments/webhook/${provider}`, 503, { data: {} },
      ({ value }) => assert.equal(value.received, false));
  }

  for (const action of ["installation", "status", "pay", "deliver", "cancel"]) {
    await check("shopper cannot mutate staff order state", "PUT", `/api/orders/:id/${action}`,
      `/api/orders/${codOrder.id}/${action}`, 403, { actor: "owner", data: {} });
  }
  await check("unrelated shopper cannot delete COD order", "DELETE", "/api/orders/:id", `/api/orders/${codOrder.id}`, 403,
    { actor: "other" }, async () => assert(await Order.exists({ _id: codOrder._id })));
  const address = await request("POST", "/api/addresses", { actor: "owner", data: {
    name: "RC3 Receipt", address: "Synthetic Street 1", city: "Cairo", state: "Cairo", type: "Shipping",
  } });
  assert.equal(address.res.status, 201);
  const addressId = address.value.address?._id ?? address.value.data?._id ?? address.value._id;
  assert(addressId);
  const addressPath = "/api/addresses/" + addressId;
  await check("other customer cannot modify the owner's address", "PUT", "/api/addresses/:id", addressPath, 403,
    { actor: "other", data: { name: "Other account" } });
  await check("other customer cannot use owner's default address", "PUT", "/api/addresses/:id/default", addressPath + "/default",
    404, { actor: "other" });
  await check("owner can set default address", "PUT", "/api/addresses/:id/default", addressPath + "/default",
    200, { actor: "owner" }, valid);
  await check("other customer cannot delete the owner's address", "DELETE", "/api/addresses/:id", addressPath,
    404, { actor: "other" });
  await Product.updateOne({ _id: pid }, { $set: { stock: 1 } });
  const checkoutData = { orderItems: [{ product: pid, quantity: 1 }], shippingAddress: addressId, paymentMethod: "cod", store: store.id };
  const checkouts = await Promise.all([1, 2].map(() => request("POST", "/api/orders", { actor: "owner", data: checkoutData })));
  assert.equal(checkouts.filter(({ res }) => res.status === 201).length, 1);
  const reserved = checkouts.find(({ res }) => res.status === 201).value.order;
  assert.equal(reserved.paymentMethod, "cod");
  assert.equal(reserved.isPaid, false);
  assert.equal((await Product.findById(pid)).stock, 0);
  rows.push({ label: "concurrent COD attempts reserve the last unit only once", method: "POST", path: "/api/orders",
    status: checkouts.map(({ res }) => res.status).sort(), result: "PASS" });
  for (const attempt of [1, 2]) {
    await check(`local COD cancellation ${attempt} preserves single release`, "PUT", "/api/orders/:id/cancel",
      `/api/orders/${reserved._id}/cancel`, 200, { actor: "admin", data: { reason: "Fixture" } },
      async () => assert.equal((await Product.findById(pid)).stock, 1));
  }
  await Product.updateOne({ _id: pid }, { $set: { stock: 10 } });
  const checkoutKey = randomUUID();
  const retryOptions = { actor: "owner", data: checkoutData, headers: { "Idempotency-Key": checkoutKey } };
  const orderFilter = { user: actors.owner._id, shippingAddress: addressId };
  const previousOrders = await Order.countDocuments(orderFilter);
  const concurrent = await Promise.all(Array.from({ length: 6 }, () => request("POST", "/api/orders", retryOptions)));
  assert.equal(concurrent.filter(({ res }) => res.status === 201).length, 1);
  assert(concurrent.every(({ res }) => [200, 201].includes(res.status)), JSON.stringify(concurrent.map(x => x.res.status)));
  const [idempotentOrder] = new Set(concurrent.map(({ value }) => value.order._id));
  assert(concurrent.every(({ value }) => value.order._id === idempotentOrder));
  assert.equal(await Order.countDocuments(orderFilter), previousOrders + 1);
  assert.equal((await Product.findById(pid)).stock, 9);
  assert.equal(await Notification.countDocuments({ user: actors.owner._id, link: `/account?tab=orders&order=${idempotentOrder}` }), 1);
  rows.push({ label: "same checkout key with enough stock commits once across six requests", method: "POST", path: "/api/orders", result: "PASS" });
  await route("checkout retry after lost confirmation returns same unpaid order", "POST", "/api/orders", 200, retryOptions,
    ({ value }) => {
      assert.equal(value.order._id, idempotentOrder);
      assert.equal(value.replayed, true);
      assert.equal(value.order.isPaid, false);
      assert.equal(value.order.paymentMethod, "cod");
    });
  await route("checkout key rejects changed quantity", "POST", "/api/orders", 409,
    { ...retryOptions, data: { ...checkoutData, orderItems: [{ product: pid, quantity: 2 }] } },
    ({ value }) => assert.equal(value.code, "CHECKOUT_KEY_CONFLICT"));
  await route("checkout key rejects changed payment method", "POST", "/api/orders", 409,
    { ...retryOptions, data: { ...checkoutData, paymentMethod: "stripe" } },
    ({ value }) => assert.equal(value.code, "CHECKOUT_KEY_CONFLICT"));
  const otherAddress = await request("POST", "/api/addresses", { actor: "other", data: {
    name: "Other fixture", address: "Synthetic Street 2", city: "Cairo", state: "Cairo", type: "Shipping",
  } });
  assert.equal(otherAddress.res.status, 201);
  await route("checkout key is scoped per customer", "POST", "/api/orders", 201,
    { ...retryOptions, actor: "other", data: { ...checkoutData, shippingAddress: otherAddress.value.address._id } },
    ({ value }) => assert.notEqual(value.order._id, idempotentOrder));
  await route("checkout rejects a malformed idempotency key", "POST", "/api/orders", 400,
    { ...retryOptions, headers: { "Idempotency-Key": "short" } });
  assert.equal((await Product.findById(pid)).stock, 8);
  const transport = new AbortController();
  const delayedKey = randomUUID();
  let afterCommit;
  let letResponseFinish;
  const reached = new Promise(resolve => { afterCommit = resolve; });
  const hold = new Promise(resolve => { letResponseFinish = resolve; });
  const originalNotify = Notification.create.bind(Notification);
  const delayedNotify = mock.method(Notification, "create", async (row, ...args) => {
    if (row?.title === "Order Placed" && String(row.user) === actors.owner.id) {
      afterCommit();
      await hold;
    }
    return originalNotify(row, ...args);
  });
  try {
    const attemptOptions = { actor: "owner", data: { ...checkoutData, paymentMethod: "stripe" },
      headers: { "Idempotency-Key": delayedKey } };
    const first = request("POST", "/api/orders", { ...attemptOptions, signal: transport.signal });
    const aborted = assert.rejects(first, { name: "AbortError" });
    await Promise.race([reached, new Promise((_, reject) => {
      const timeout = setTimeout(() => reject(new Error("Checkout never committed")), 5000);
      timeout.unref();
    })]);
    transport.abort();
    await aborted;
    await route("timed-out online checkout replays without creating a payment session", "POST", "/api/orders", 200,
      attemptOptions, ({ value }) => {
        assert.equal(value.replayed, true);
        assert.equal(value.order.paymentMethod, "stripe");
        assert.equal(value.order.isPaid, false);
        assert(!value.order.paymentResult?.id);
      });
    assert.equal(await Order.countDocuments({ user: actors.owner._id, paymentMethod: "stripe", shippingAddress: addressId }), 1);
    assert.equal((await Product.findById(pid)).stock, 7);
  } finally {
    letResponseFinish();
    delayedNotify.mock.restore();
  }
  await runRemainingContracts({ request, check, route, actors, store, product, addressId, orderFields, auth: sessions, fixtureOutbound });
  await route("logout clears access and refresh cookies", "POST", "/api/users/logout", 200, { actor: "owner" },
    ({ res }) => assert.equal(res.headers.getSetCookie().filter(value => /^(accessToken|refreshToken)=;/.test(value)).length, 2));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  const summary = { databaseVerified: mongoose.connection.db?.databaseName === database, checks: rows };
  console.log(JSON.stringify(summary));
  api.close();
  await mongoose.disconnect();
  const cleanup = new mongoose.mongo.MongoClient(uri);
  try {
    await cleanup.db(database).dropDatabase();
  } finally {
    await cleanup.close();
  }
  if (rows.some(row => row.result === "FAIL")) process.exitCode = 1;
}
