import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "node:test";
import bcrypt from "bcryptjs";
import Advertisement from "../models/advertisement.model.js";
import Category from "../models/category.model.js";
import StudentProfile from "../models/studentProfile.model.js";
import StudentProgram from "../models/studentProgram.model.js";
import Store from "../models/store.model.js";
import jwt from "jsonwebtoken";
import { v2 as cloudinary } from "cloudinary";
import mongoose from "mongoose";
import Address from "../models/address.model.js";
import Collection from "../models/collection.model.js";
import Order from "../models/order.model.js";
import Product from "../models/product.model.js";
import SocialThread from "../models/socialThread.model.js";
import StockAlert from "../models/stockAlert.model.js";
import User from "../models/user.model.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iC0AAAAAASUVORK5CYII=", "base64");
function media(bytes = png) {
  const form = new FormData();
  form.append("image", new Blob([bytes], { type: "image/png" }), "fixture.png");
  return form;
}

export async function runRemainingContracts({ request, check, route, actors, store, product, addressId, orderFields, fixtureOutbound }) {
  const localId = String(new mongoose.Types.ObjectId());
  const verify = test => ({ value }) => test(value);
  const truth = verify(value => assert.equal(value.success, true));
  const failure = verify(value => assert.equal(value.success, false));
  const rc = (label, method, pattern, status, options, validate) => check(label, method, pattern,
    pattern.replace(/:[A-Za-z]+/g, localId), status, options, validate);
  const pid = product.id;
  const inbox = "/api/social-inbox";
  const inboxOrigin = "https://inbox.rc4.test";
  const inboxPassword = "RC4-test-fixture-password!";
  const metaSecret = randomUUID();
  const relaySecret = randomUUID();
  Object.assign(process.env, {
    BELGMLA_STAGING_INBOX_ORIGIN: inboxOrigin,
    INBOX_LOGIN_EMAIL: "inbox-owner@example.test", INBOX_PASSWORD_HASH: await bcrypt.hash(inboxPassword, 4),
    INBOX_SESSION_SECRET: randomUUID() + randomUUID(),
    WHATSAPP_PHONE_NUMBER_ID: "fixture-account", WHATSAPP_TOKEN: "fixture-token",
    WHATSAPP_APP_SECRET: metaSecret, META_VERIFY_TOKEN: metaSecret, TIKTOK_RELAY_TOKEN: relaySecret,
  });
  let sent = 0;
  fixtureOutbound.set("graph.facebook.com", (url, init) => {
    assert(url.pathname.endsWith("/fixture-account/messages"));
    assert.equal(init.method, "POST");
    sent++;
    return Response.json({ messages: [{ id: "mock-whatsapp-receipt" }] });
  });
  const inboxRequest = (cookie, data) => ({ headers: { Origin: inboxOrigin, ...(cookie ? { Cookie: cookie } : {}) }, data });
  const cookieFor = res => res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
  await route("production Inbox origin cannot sign in against staging", "POST", inbox + "/login", 403,
    { headers: { Origin: "https://inbox.belgmla.com" }, data: {} });
  const login = await route("Inbox owner signs in through exact staging origin", "POST", inbox + "/login", 200,
    inboxRequest("", { email: "inbox-owner@example.test", password: inboxPassword }), ({ res, value }) => {
      assert.equal(value.role, "owner");
      assert.match(res.headers.getSetCookie()[0], /HttpOnly.*Secure.*SameSite=Strict/i);
    });
  const ownerSession = cookieFor(login.res);
  const invite = await route("owner creates one scoped invite without sending mail", "POST", inbox + "/members", 201,
    inboxRequest(ownerSession, { email: "inbox-member@example.test" }), verify(value => assert.equal(new URL(value.url).origin, inboxOrigin)));
  const token = new URL(invite.value.url).hash.split("=")[1];
  const activated = await route("member activates through the issued one-time invite", "POST", inbox + "/activate", 200,
    inboxRequest("", { token, password: inboxPassword }), verify(value => assert.equal(value.role, "member")));
  const memberSession = cookieFor(activated.res);
  await route("used invite cannot activate again", "POST", inbox + "/activate", 400, inboxRequest("", { token, password: inboxPassword }));
  await route("owner sees active roster without password or invite fields", "GET", inbox + "/members", 200, inboxRequest(ownerSession),
    verify(value => assert.deepEqual(value.items, [{ email: "inbox-member@example.test", status: "active" }])));
  await route("member cannot export owner roster", "GET", inbox + "/members", 403, inboxRequest(memberSession));
  await route("session uses Inbox member role", "GET", inbox + "/session", 200, inboxRequest(memberSession),
    verify(value => assert.equal(value.role, "member")));
  const thread = await SocialThread.create({ channel: "whatsapp", externalId: "fixture-recipient", accountId: "fixture-account",
    lastInboundAt: new Date(), history: [{ role: "user", content: "Fixture request" }] });
  const second = await SocialThread.create({ channel: "instagram", externalId: "fixture-recipient", accountId: "fixture-instagram",
    lastInboundAt: new Date(), history: [{ role: "user", content: "Different channel's fixture" }] });
  await check("Inbox channel filter isolates conversations", "GET", inbox, inbox + "?channel=whatsapp", 200, inboxRequest(memberSession),
    verify(value => { assert(JSON.stringify(value).includes(thread.id)); assert(!JSON.stringify(value).includes(second.id)); }));
  await route("Inbox overview returns provider state and separate channels", "GET", inbox + "/overview", 200,
    inboxRequest(memberSession), verify(value => assert(value.channels.some(row => row.channel === "whatsapp" && row.connected))));
  const inboxFile = await route("Inbox stores a safe PNG locally", "POST", inbox + "/images", 201,
    inboxRequest(memberSession, media()), verify(value => assert.equal(new URL(value.url).origin, inboxOrigin)));
  const mediaPath = new URL(inboxFile.value.url).pathname;
  await check("opaque Inbox media URL serves exact bytes", "GET", inbox + "/media/:key", mediaPath, 200,
    undefined, ({ res, bytes }) => { assert.equal(res.headers.get("content-type"), "image/png"); assert(bytes.equals(png)); });
  await route("owner saves bounded training data", "PUT", inbox + "/training", 200,
    inboxRequest(ownerSession, { instructions: "Fixture tone", examples: [{ question: "Camera?", answer: "Synthetic fixture" }] }),
    verify(value => assert.equal(value.examples.length, 1)));
  await route("owner reads saved training data", "GET", inbox + "/training", 200, inboxRequest(ownerSession),
    verify(value => assert.equal(value.instructions, "Fixture tone")));
  await route("member cannot change training", "PUT", inbox + "/training", 403, inboxRequest(memberSession, {}));
  const threadPath = inbox + "/" + thread.id;
  await check("Inbox thread returns only its own transcript", "GET", inbox + "/:id", threadPath, 200,
    inboxRequest(memberSession), verify(value => assert.deepEqual(value.messages.map(row => row.content), ["Fixture request"])));
  await check("assigning Inbox thread to human persists ownership state", "PATCH", inbox + "/:id/assignment", threadPath + "/assignment", 200,
    inboxRequest(memberSession, { assignment: "team" }), verify(value => assert.equal(value.status, "human")));
  const reply = { text: "Synthetic reply", requestId: randomUUID() };
  for (const attempt of [1, 2]) {
    await check(`Inbox reply attempt ${attempt} uses one mocked provider send`, "POST", inbox + "/:id/replies",
      threadPath + "/replies", 200, inboxRequest(memberSession, reply), verify(value => assert(value.accepted)));
  }
  assert.equal(sent, 1);
  const updated = await SocialThread.findById(thread.id);
  assert.equal(updated.history.filter(row => row.requestId === reply.requestId).length, 1);
  await route("Inbox logout expires only the scoped cookie", "POST", inbox + "/logout", 204,
    inboxRequest(memberSession), ({ res }) => assert.match(res.headers.getSetCookie()[0], /inbox=;/));

  const signupChallenge = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": metaSecret, "hub.challenge": "fixture-challenge" });
  await check("Meta verify echoes only the matching challenge", "GET", "/api/social/webhook/meta", "/api/social/webhook/meta?" + signupChallenge,
    200, undefined, ({ bytes }) => assert.equal(bytes.toString(), "fixture-challenge"));
  const metaRaw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "fixture-account" },
    statuses: [{ id: "mock-whatsapp-receipt", status: "delivered", timestamp: String(Math.floor(Date.now() / 1000)) }],
  } }] }] }, null, 2);
  const sig = (data, secret) => "sha256=" + createHmac("sha256", secret).update(data).digest("hex");
  await route("Meta webhook denies requests without provider signature", "POST", "/api/social/webhook/meta", 403, { raw: metaRaw });
  for (const attempt of [1, 2]) {
    await route(`Meta authentic delivery acknowledgment ${attempt}`, "POST", "/api/social/webhook/meta", 200,
      { raw: metaRaw, headers: { "x-hub-signature-256": sig(metaRaw, metaSecret) } });
  }
  for (let i = 0; i < 20; i++) {
    if ((await SocialThread.findById(thread.id)).history.at(-1).delivery === "delivered") break;
    await delay(30);
  }
  assert.equal((await SocialThread.findById(thread.id)).history.at(-1).delivery, "delivered");
  const tiktok = JSON.stringify({ messageId: "relay-no-recipient-fixture", message: "Fixture" });
  await route("TikTok accepts a signed fixture without recipient and does not send", "POST", "/api/social/webhook/tiktok", 200,
    { raw: tiktok, headers: { "x-relay-signature": sig(tiktok, relaySecret) } });
  await route("social status reports configured channel without credentials", "GET", "/api/social/status", 200,
    undefined, verify(value => { assert(value.channels.whatsapp); assert(!JSON.stringify(value).includes("fixture-token")); }));
  assert.equal(sent, 1);
  delete process.env.WHATSAPP_TOKEN;
  delete process.env.WHATSAPP_PHONE_NUMBER_ID;

  await route("upload status explains missing provider settings", "GET", "/api/upload/test", 200,
    undefined, verify(value => assert.equal(value.configured, false)));
  await route("valid upload without provider config fails cleanly", "POST", "/api/upload/upload", 503, { actor: "owner", data: media() });
  await route("upload rejects non-image bytes", "POST", "/api/upload/upload", 400,
    { actor: "owner", data: media(Buffer.from("fixture text")) }, verify(value => assert.equal(value.code, "UNSUPPORTED_FILE_TYPE")));
  await route("upload reports multipart size limit before storage", "POST", "/api/upload/upload", 413,
    { actor: "owner", data: media(Buffer.concat([png, Buffer.alloc(22000)])) }, failure);
  await route("image migration status with empty local workload", "GET", "/api/upload/migration/status", 200,
    { actor: "admin" }, verify(value => { assert.equal(value.configured, false); assert(Array.isArray(value.hosts)); }));
  await route("migration stops while credentials are missing", "POST", "/api/upload/migration/run", 409, { actor: "admin", data: {} }, failure);
  await route("migration pending returns the exact empty workload", "GET", "/api/upload/migration/pending", 200,
    { actor: "admin" }, verify(value => assert.deepEqual(value.items, [])));
  await route("migration intake stays closed while storage is unconfigured", "POST", "/api/upload/migration/push", 409,
    { actor: "admin", data: media() }, failure);
  let uploads = 0;
  const mockUpload = mock.method(cloudinary.uploader, "upload_stream", (options, callback) => ({
    end(bytes) {
      assert.equal(options.resource_type, "image");
      assert(bytes.equals(png)); uploads++;
      callback(null, { secure_url: "https://res.cloudinary.com/rc4-fixture/fixture.png", public_id: "fixture/rc4" });
    },
  }));
  const mockMove = mock.method(cloudinary.uploader, "upload", async url => {
    assert.equal(url, "https://fixture-media.rc4.test/primary.png");
    return { secure_url: "https://res.cloudinary.com/rc4-fixture/synthetic-migration.png" };
  });
  const mockDelete = mock.method(cloudinary.uploader, "destroy", async id => {
    assert.equal(id, "fixture/rc4");
    return { result: "ok" };
  });
  Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: "rc4-fixture", CLOUDINARY_API_KEY: "local-only", CLOUDINARY_API_SECRET: randomUUID() });
  try {
    await route("valid file calls mocked storage once", "POST", "/api/upload/upload", 200, { actor: "owner", data: media() },
      verify(value => assert.equal(value.public_id, "fixture/rc4")));
    assert.equal(uploads, 1);
    await route("only admin may delete mocked uploaded asset", "DELETE", "/api/upload/delete", 403,
      { actor: "owner", data: { public_id: "fixture/rc4" } });
    await route("admin deletes the fixture asset through mock", "DELETE", "/api/upload/delete", 200,
      { actor: "admin", data: { public_id: "fixture/rc4" } }, verify(value => assert.equal(value.result.result, "ok")));
    assert.equal(mockDelete.mock.callCount(), 1);
    const fixtureMedia = "https://fixture-media.rc4.test/primary.png";
    fixtureOutbound.set("fixture-media.rc4.test", () => new Response(png, { status: 200, headers: { "Content-Type": "image/png" } }));
    await Product.updateOne({ _id: pid }, { $set: { images: [{ url: fixtureMedia }, { url: fixtureMedia }] } });
    await check("migration lists the expected two synthetic assets", "GET", "/api/upload/migration/pending",
      "/api/upload/migration/pending?kind=product&limit=1", 200, { actor: "admin" },
      verify(value => { assert.equal(value.remaining, 2); assert.equal(value.items[0].productId, pid); }));
    await route("migration advances exactly one item through mocked storage", "POST", "/api/upload/migration/run",
      200, { actor: "admin", data: { scope: "primary", limit: 1 } }, verify(value => assert.equal(value.moved, 1)));
    assert.equal(mockMove.mock.callCount(), 1);
    const push = () => {
      const form = media();
      form.append("productId", pid);
      form.append("index", "1");
      return form;
    };
    await route("manual migration stores isolated bytes for an existing image", "POST", "/api/upload/migration/push",
      200, { actor: "admin", data: push() }, truth);
    await route("replayed manual migration skips a completed image", "POST", "/api/upload/migration/push",
      200, { actor: "admin", data: push() }, verify(value => assert.equal(value.skipped, true)));
    assert.equal(uploads, 2);

  } finally {
    mockUpload.mock.restore(); mockDelete.mock.restore(); mockMove.mock.restore();
    for (const key of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) delete process.env[key];
  }

  const accurate = "/api/accurate";
  await route("Accurate settings mask secrets and report disconnected", "GET", accurate + "/settings", 200,
    { actor: "admin" }, verify(value => assert.equal(value.credentialsConfigured, false)));
  await route("admin saves Accurate mappings without exposing credentials", "PUT", accurate + "/settings", 200, {
    actor: "admin", data: { enabled: true, serviceId: 3, mappings: [{ governorate: "Cairo", zoneId: 1, subzoneId: 2 }] },
  }, verify(value => assert.equal(value.settings.mappings[0].zoneId, 1)));
  let shipments = 0;
  const shipment = { id: 73, code: "RC4-SYNTHETIC", trackingUrl: "https://accurate.rc4.test/fixture",
    status: { id: 1, code: "PENDING", name: "Pending" } };
  fixtureOutbound.set("accurate.rc4.test", (url, init) => {
    assert.equal(url.pathname, "/graphql");
    const { query, variables } = JSON.parse(init.body);
    if (query.includes("mutation Login")) return Response.json({ data: { login: { token: "mock-token", expiresAt: 3600 } } });
    assert.equal(init.headers.Authorization, "Bearer mock-token");
    if (query.includes("query ListZones")) return Response.json({ data: { listZonesDropdown: [{ id: 1, name: "Cairo" }] } });
    if (query.includes("query ListServices")) return Response.json({ data: { listShippingServicesDropdown: [{ id: 3, name: "Fixture" }] } });
    if (query.includes("mutation SaveShipment")) {
      assert.equal(variables.input.paymentTypeCode, "COLC");
      shipments++;
      return Response.json({ data: { saveShipment: shipment } });
    }
    assert(query.includes("query Shipment"));
    return Response.json({ data: { shipment } });
  });
  Object.assign(process.env, { ACCURATE_USERNAME: "local-fixture", ACCURATE_PASSWORD: "fixture-only" });
  await route("Accurate enumerates zones via local handoff mock", "GET", accurate + "/zones", 200, { actor: "admin" },
    verify(value => assert.equal(value.zones[0].name, "Cairo")));
  await route("Accurate enumerates mocked shipping services", "GET", accurate + "/services", 200, { actor: "admin" },
    verify(value => assert.equal(value.services[0].id, 3)));
  await Address.updateOne({ _id: addressId }, { $set: { phone: "01000000010" } });
  const toShip = await Order.create({ ...orderFields, paymentMethod: "cod", shippingAddress: addressId });
  const shipmentPath = accurate + "/orders/" + toShip.id;
  await check("Accurate mock creates and persists a COD waybill", "POST", accurate + "/orders/:id/shipment", shipmentPath + "/shipment", 201,
    { actor: "admin" }, verify(value => assert.equal(value.order.trackingNumber, shipment.code)));
  await check("Accurate stops a sequential duplicate waybill", "POST", accurate + "/orders/:id/shipment", shipmentPath + "/shipment",
    400, { actor: "admin" }, failure);
  await check("Accurate tracking sync preserves business order status", "GET", accurate + "/orders/:id/tracking", shipmentPath + "/tracking",
    200, { actor: "admin" }, async () => { const order = await Order.findById(toShip.id); assert.equal(order.status, "pending"); assert.equal(order.shipment.code, shipment.code); });
  assert.equal(shipments, 1);
  delete process.env.ACCURATE_USERNAME;
  delete process.env.ACCURATE_PASSWORD;

  const goodCollection = await Collection.create({ name: "RC4 Collection", store: store._id, items: [{ product: product._id, quantity: 1 }],
    bundlePrice: product.price - 1, isActive: true });
  const collectionPath = "/api/collections/" + goodCollection.id;
  await check("public collection returns the published bundle", "GET", "/api/collections/:id", collectionPath, 200,
    undefined, verify(value => assert.equal(value.collection._id, goodCollection.id)));
  await route("add collection creates one cart line", "POST", "/api/collections/cart", 201,
    { actor: "owner", data: { collectionId: goodCollection.id, quantity: 1 } },
    verify(value => assert.equal(value.cart.filter(row => row.type === "collection").length, 1)));
  const collectionCartPath = "/api/collections/cart/" + goodCollection.id;
  await check("another customer cannot update this cart line", "PUT", "/api/collections/cart/:collectionId", collectionCartPath, 404,
    { actor: "other", data: { quantity: 4 } });
  await check("collection quantity updates on owner's cart", "PUT", "/api/collections/cart/:collectionId", collectionCartPath, 200,
    { actor: "owner", data: { quantity: 2 } }, verify(value => assert(value.cart.some(row => row.quantity === 2))));
  await check("collection removal removes only the user's cart line", "DELETE", "/api/collections/cart/:collectionId", collectionCartPath,
    200, { actor: "owner" }, verify(value => assert(!value.cart.length)));

  const reviewProduct = await Product.create({
    name: "RC4 Confirmed Review Fixture", sku: "RC4-REVIEW", price: 50, stock: 5,
    category: product.category, store: store._id, isActive: true, approvalStatus: "approved",
  });
  const order = await Order.create({ ...orderFields,
    orderItems: [{ product: reviewProduct._id, quantity: 1, price: 50 }], paymentMethod: "cod", status: "delivered",
    isDelivered: true, deliveredAt: new Date(Date.now() - 4 * 86400000) });
  const reviewProductPath = "/api/products/" + reviewProduct.id;
  await check("eligible customer saves a review for a delivered order", "POST", "/api/products/:productId/reviews", reviewProductPath + "/reviews",
    201, { actor: "owner", data: { rating: 4, comment: "Fixture review" } }, truth);
  const reviewed = await Product.findById(reviewProduct.id);
  const review = reviewed.reviews.find(row => row.comment === "Fixture review");
  if (review) {
    const reviewPath = reviewProductPath + "/reviews/" + review._id;
    await check("only the review owner can edit", "PUT", "/api/products/:productId/reviews/:reviewId", reviewPath, 403,
      { actor: "other", data: { rating: 3, comment: "Fixture" } }, failure);
    await check("review owner updates persisted text", "PUT", "/api/products/:productId/reviews/:reviewId", reviewPath, 200,
      { actor: "owner", data: { rating: 3, comment: "Updated fixture" } }, truth);
    await check("review owner deletes authored review", "DELETE", "/api/products/:productId/reviews/:reviewId", reviewPath, 200,
      { actor: "owner" }, truth);
  }
  const productPath = "/api/products/" + pid;
  await check("stock alert deduplicates a repeated local subscription", "POST", "/api/products/:productId/notify", productPath + "/notify",
    201, { data: { email: "stock@example.test" } }, truth);
  await request("POST", productPath + "/notify", { data: { email: "stock@example.test" } });
  assert.equal(await StockAlert.countDocuments({ product: pid, email: "stock@example.test" }), 1);
  await check("customer suggests a price without changing catalogue price", "POST", "/api/products/:productId/suggest-price",
    productPath + "/suggest-price", 201, { actor: "owner", data: { suggestedPrice: 300, note: "Local quote" } }, truth);
  const suggestion = (await Product.findById(pid)).suggestedPrices.at(-1);
  if (suggestion) {
    await check("operator reviews a price suggestion without changing list price", "PUT",
      "/api/products/:productId/price-suggestions/:suggestionId", productPath + "/price-suggestions/" + suggestion._id, 200,
      { actor: "admin", data: { status: "rejected" } }, truth);
  }

  const cronSecret = randomUUID();
  process.env.CRON_SECRET = cronSecret;
  const fixedNow = Date.now();
  await User.updateOne({ _id: actors.owner._id }, {
    $set: { cart: [{ product: product._id, quantity: 1 }], cartUpdatedAt: new Date(fixedNow - 2 * 3600000),
      "cartRecovery.stage": 0, "emailPreferences.cartRecovery": true },
  });
  await Product.updateOne({ _id: pid }, { $set: {
    saleActive: false, salePercentage: 10, saleStartsAt: new Date(fixedNow - 3600000), saleEndsAt: new Date(fixedNow + 3600000),
  } });
  const clock = mock.timers;
  clock.enable({ apis: ["Date"], now: fixedNow });
  try {
    const cron = { headers: { Authorization: "Bearer " + cronSecret } };
    await route("cron rejects absent bearer", "GET", "/api/cron/sale-scheduler", 401, undefined, failure);
    await route("clock-controlled sale cron activates the due sale", "GET", "/api/cron/sale-scheduler", 200, cron,
      verify(value => assert.equal(value.activated, 1)));
    await route("sale cron replay leaves completed work unchanged", "GET", "/api/cron/sale-scheduler", 200, cron,
      verify(value => assert.equal(value.activated, 0)));
    await route("cart cron identifies synthetic idle cart without sending mail", "GET", "/api/cron/cart-recovery", 200, cron,
      verify(value => { assert.equal(value.processed, 1); assert.equal(value.sent, 0); }));
    await route("review cron finds due delivered order without sending mail", "GET", "/api/cron/post-purchase", 200, cron,
      verify(value => { assert.equal(value.processed, 1); assert.equal(value.sent, 0); }));
    await route("stock cron recognises restock without burning notification", "GET", "/api/cron/stock-alerts", 200, cron,
      verify(value => { assert.equal(value.sent, 0); assert(value.processed >= 1); }));
    await route("student cron executes maintenance with the fixture clock", "GET", "/api/cron/student-programme", 200, cron, truth);
  } finally {
    clock.reset();
    delete process.env.CRON_SECRET;
  }
  await route("backend root responds without database or credential details", "GET", "/", 200, undefined,
    verify(value => assert.equal(value.service, "blgomla-api")));

  const vendorInput = {
    businessName: "RC4 New Business", businessType: "individual", legalEntityType: "other",
    licenseNumber: "RC4-TEST-LICENSE", companyName: "RC4 New Company", companyAddress: "Synthetic Street",
    issueDate: "2025-01-01", expiryDate: "2030-01-01", contactPersonName: "Fixture Vendor",
    email: "vendor-registration@example.test", phone: "01000000020", address: "Synthetic Street",
    city: "Cairo", governorate: "Cairo", businessDescription: "Local fixture business", storeName: "RC4 New Store",
    accountEmail: "vendor-registration@example.test", password: "Local-fixture-password!",
    termsAccepted: true, privacyPolicyAccepted: true,
  };
  const registration = await route("vendor registration makes a pending and inactive account", "POST", "/api/stores/register", 201,
    { data: vendorInput }, verify(value => assert.equal(value.vendor.status, "pending")));
  if (registration.value?.vendor?._id) {
    assert.equal((await User.findOne({ email: vendorInput.accountEmail })).active, false);
    const newVendorPath = "/api/stores/vendors/" + registration.value.vendor._id;
    await check("unrelated customer cannot read private vendor dossier", "GET", "/api/stores/vendors/:vendorId",
      newVendorPath, 403, { actor: "other" });
    await check("admin can retrieve the pending vendor dossier", "GET", "/api/stores/vendors/:vendorId",
      newVendorPath, 200, { actor: "admin" }, verify(value => assert.equal(value.vendor.status, "pending")));
    await route("repeat registration creates no second store", "POST", "/api/stores/register", 400,
      { data: vendorInput }, failure);
    assert.equal(await Store.countDocuments({ businessName: vendorInput.businessName }), 1);
  }

  await route("contact enquiry records synthetic message locally", "POST", "/api/contact", 201, {
    data: { name: "Fixture", email: "contact@example.test", message: "Local enquiry" },
  }, async ({ value }) => assert(await mongoose.connection.db.collection("contactmessages")
    .findOne({ _id: new mongoose.Types.ObjectId(value.id), message: "Local enquiry" })));
  const endpoint = "https://fcm.googleapis.com/fcm/send/fixture-rc4";
  await User.updateOne({ _id: actors.owner._id }, { $set: { pushSubscriptions: [{ endpoint, keys: { p256dh: "test", auth: "test" } }] } });
  await route("removing a push subscription only affects the caller", "DELETE", "/api/notifications/push-subscribe", 200, {
    actor: "other", data: { endpoint },
  }, async () => assert.equal((await User.findById(actors.owner._id).select("+pushSubscriptions")).pushSubscriptions.length, 1));
  await route("owner removes the fixture push subscription", "DELETE", "/api/notifications/push-subscribe", 200, {
    actor: "owner", data: { endpoint },
  }, async () => assert.equal((await User.findById(actors.owner._id).select("+pushSubscriptions")).pushSubscriptions.length, 0));
  await route("non-owner cannot request a return", "POST", "/api/returns", 403,
    { actor: "other", data: { orderId: order.id, reason: "Fixture only" } }, failure);
  await route("owner requests a delivered return without moving payment", "POST", "/api/returns", 201,
    { actor: "owner", data: { orderId: order.id, reason: "Fixture only" } },
    verify(value => assert.equal(value.return.order, order.id)));
  await route("duplicate return is rejected", "POST", "/api/returns", 400,
    { actor: "owner", data: { orderId: order.id, reason: "Fixture only" } }, failure);

  const ad = await Advertisement.create({ title: "Fixture ad", position: "announcement" });
  for (const event of ["view", "click"]) {
    await check(`ad ${event} increments the local metric`, "POST", `/api/advertisements/:advertisementId/${event}`,
      `/api/advertisements/${ad.id}/${event}`, 200, undefined,
      async () => assert.equal((await Advertisement.findById(ad.id))[`${event}Count`], 1));
  }
  await route("quotation estimates the selected collection locally", "POST", "/api/quotations", 201, {
    data: { collectionId: goodCollection.id, collectionQuantity: 2,
      customer: { name: "Local quote", email: "quotation@example.test", phone: "01000000001" } },
  }, verify(value => assert.equal(value.quotation.estimatedTotal, 2 * goodCollection.bundlePrice)));

  const asked = await check("signed-in customer asks about a product", "POST", "/api/questions/product/:productId", "/api/questions/product/" + pid,
    201, { actor: "owner", data: { text: "Fixture question" } }, verify(value => assert.equal(value.question.text, "Fixture question")));
  if (asked.value?.question?._id) {
    const questionPath = "/api/questions/" + asked.value.question._id;
    await check("product vendor posts a verified official answer", "POST", "/api/questions/:id/answers", questionPath + "/answers",
      201, { actor: "vendor", data: { text: "Fixture answer" } }, verify(value => assert(value.question.answers[0].isOfficial)));
    await check("unrelated customer cannot delete a question", "DELETE", "/api/questions/:id", questionPath, 403, { actor: "other" });
    await check("question owner can remove their thread", "DELETE", "/api/questions/:id", questionPath, 200, { actor: "owner" }, truth);
  }

  await route("public subscriber request validates email", "POST", "/api/subscribers", 400,
    { data: { email: "not-an-address" } }, failure);
  const subscriber = { data: { email: "local-subscriber@example.test" } };
  await route("valid subscription is stored", "POST", "/api/subscribers", 200, subscriber, truth);
  await route("repeat public subscription is idempotent", "POST", "/api/subscribers", 200, subscriber, truth);
  await route("coming-soon subscriber does not send mail", "POST", "/api/site-mode/subscribe", 200,
    { data: { email: "launch@example.test", locale: "ar" } }, truth);
  const unsubscribe = jwt.sign({ uid: actors.other.id, t: "marketing" }, process.env.JWT_SECRET, { expiresIn: "5m" });
  await check("signed unsubscribe link persists only the requested preference", "GET", "/api/emails/unsubscribe",
    "/api/emails/unsubscribe?token=" + encodeURIComponent(unsubscribe), 200, undefined,
    async () => assert.equal((await User.findById(actors.other._id)).emailPreferences.marketing, false));
  await route("one-click unsubscribe POST is replay safe", "POST", "/api/emails/unsubscribe", 200,
    { data: { token: unsubscribe } }, async () => assert.equal((await User.findById(actors.other._id)).emailPreferences.marketing, false));

  await check("published home layout falls back to its bundled registry", "GET", "/api/layouts/:page", "/api/layouts/home", 200,
    undefined, verify(value => assert(JSON.stringify(value).includes("hero"))));
  const visibility = "/api/storefront-visibility/categories";
  await check("operator reads category storefront arrangement", "GET", "/api/storefront-visibility/:kind", visibility, 200,
    { actor: "admin" }, verify(value => assert(value.items.some(row => row._id === String(product.category)))));
  await check("operator toggles persisted category visibility", "PUT", "/api/storefront-visibility/:kind", visibility, 200, {
    actor: "admin", data: { items: [{ _id: product.category, showInMenu: false }] },
  }, async () => assert.equal((await Category.findById(product.category)).showInMenu, false));

  const program = await StudentProgram.load();
  program.enabled = true;
  program.domains = [{ domain: "faculty.example.test", faculty: "engineering", university: "RC4 Local University" }];
  await program.save();
  await route("student application validates an approved faculty domain", "POST", "/api/students/apply", 422,
    { actor: "other", data: { universityEmail: "student@outside.example.test" } }, failure);
  await route("student application reports mail delivery unavailable without sending", "POST", "/api/students/apply", 502,
    { actor: "other", data: { universityEmail: "student@faculty.example.test" } }, failure);
  const profile = await StudentProfile.findOne({ user: actors.other._id });
  if (profile) {
    const proof = profile.issueVerificationToken(10);
    await profile.save();
    await route("student verifies the synthetic mailbox and obtains membership", "POST", "/api/students/verify", 200,
      { data: { token: proof } }, async () => assert.equal((await StudentProfile.findById(profile.id)).status, "verified"));
    await check("student path-format rejects an already-used verification proof", "POST", "/api/students/verify/:token",
      "/api/students/verify/" + proof, 400, undefined, failure);
    const newProof = profile.issueVerificationToken(10);
    await profile.save();
    await check("student path-format accepts a fresh confirmed link", "POST", "/api/students/verify/:token",
      "/api/students/verify/" + newProof, 200, undefined, truth);
  }
  await route("student preview excludes general-audience product from discount", "POST", "/api/students/discount/preview", 200,
    { actor: "other", data: { cartItems: [{ product: pid, quantity: 1, price: 500 }] } },
    verify(value => assert(JSON.stringify(value).includes('"eligibleSubtotal":0'))));
  assert.equal((await Order.findById(order.id)).status, "delivered");
}
