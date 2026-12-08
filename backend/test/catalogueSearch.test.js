import test from "node:test";
import assert from "node:assert/strict";
import { catalogueSearch, productSearchClauses } from "../utils/catalogueSearch.js";

const title = "Hikvision DS-KH6110-WE1 Network Camera";

test("explicit references match nonbreaking spaces and full long titles", () => {
  const compact = catalogueSearch("سعر Magsafe Charger Silicone Cover Normal");
  assert.match("Magsafe\u00a0Charger Silicone Cover Normal", compact.referenceExact);
  assert.doesNotMatch("Magsafe Charger Silicone Cover Normal V2", compact.referenceExact);
  const longTitle = "Brand RTX™ Camera " + "Fixture Component ".repeat(10) + "Model X9";
  const long = catalogueSearch(`مواصفات ${longTitle}`);
  assert.match(longTitle, long.referenceExact);
  assert.doesNotMatch(longTitle.replace("X9", "X8"), long.referenceExact);
});

test("known bilingual aliases and single-edit spellings match the actual brand", () => {
  for (const query of ["Hikvision", "هيك فيجن", "هيكفيجن", "hikvison", "hikivsion"]) {
    const { tokens } = catalogueSearch(query);
    assert.equal(tokens.length, 1, query);
    assert.match(title, tokens[0], query);
    assert.doesNotMatch("Dahua Network Camera", tokens[0], query);
  }
});

test("compact and hyphenated model numbers match at a word boundary", () => {
  for (const query of ["DS-KH6110-WE1", "DSKH6110WE1"]) {
    const { model } = catalogueSearch(query);
    assert.match(title, model);
    assert.doesNotMatch("DS-KH6110-WE10 Network Camera", model);
    assert.doesNotMatch("XDS-KH6110-WE1 Network Camera", model);
  }
});

test("Arabic budget retains product type and parses Arabic-Indic digits", () => {
  const search = catalogueSearch("كاميرات أقل من ٥٠٠ جنيه");
  assert.equal(search.maxPrice, 500);
  assert.equal(search.tokens.length, 1);
  assert.match(title, search.tokens[0]);
  assert.match("كآمِيرَة مراقبة", search.tokens[0]);
  assert.doesNotMatch("Hikvision CCTV Cable", search.tokens[0]);
});

test("literal brand lookup, prefix suggestions and bounded technical expansion", () => {
  const brands = [{ _id: "brand1", name: "Hikvision" }, { _id: "brand2", name: "Dahua" }];
  const suggestions = catalogueSearch("Hikvi", { autocomplete: true });
  const match = productSearchClauses(suggestions, [], brands)[0].$or;
  assert.deepEqual(match.find(term => term.brand), { brand: { $in: ["brand1"] } });
  assert.equal(match.some(term => term.description), false);
  const technical = productSearchClauses(catalogueSearch("16CH"))[0].$or;
  assert.equal(technical.some(term => term["attributes.value"] instanceof RegExp), true);
});

test("Egyptian requests extract verifiable constraints separately from product identity", () => {
  const cases = [
    ["عايز كاميرا للمحل تسجل صوت وصورة.", "كاميرا", { audio: true }],
    ["عايز جهاز تسجيل يشغل 16 كاميرا 4 ميجا.", "recorder", { channels: 16, resolution: 4 }],
    ["عايز سويتش يشغل 8 كاميرات IP.", "سويتش", { minPorts: 8 }],
    ["عايز كاميرا واي فاي في حدود 1500 جنيه.", "كاميرا", { maxPrice: 1500, wifi: true }],
    ["عايز جهاز بصمة 100 موظف.", "attendance", { minUsers: 100 }],
    ["عايز كابل شبكة لمسافة 100 متر.", "كابل", { networkCable: true, length: 100 }],
  ];
  for (const [query, terms, filters] of cases) {
    const search = catalogueSearch(query);
    assert.equal(search.intent.terms, terms);
    assert.deepEqual(search.intent.filters, filters);
    assert.equal(search.tokens.length, 1);
  }
});

test("advanced catalogue discovery distinguishes requirements, preferences and budget", async () => {
  const { understandCatalogueQuery } = await import("../utils/catalogueUnderstanding.js");
  const camera = understandCatalogueQuery("عايز كاميرا هايكفيجن ٤ ميجا بصوت في حدود ١٥٠٠ جنيه");
  assert.equal(camera.category, "camera");
  assert.equal(camera.brand, "Hikvision");
  assert.equal(camera.maxPrice, 1500);
  assert.deepEqual(camera.specs, { resolutionMP: 4, microphone: true });
  const laptop = understandCatalogueQuery("laptop for travel between 9000 and 15000 EGP, preferably 16 GB RAM");
  assert.equal(laptop.minPrice, 9000);
  assert.equal(laptop.maxPrice, 15000);
  assert.deepEqual(laptop.specs, {});
  assert.deepEqual(laptop.preferences, { ramGB: 16 });
});

test("product compatibility keeps protocol, target model and target specs separate", async () => {
  const { understandCatalogueQuery } = await import("../utils/catalogueUnderstanding.js");
  const nvr = understandCatalogueQuery("NVR مناسب لكاميرات Hikvision 6MP DS-2CD6086");
  assert.deepEqual(nvr.categories, ["NVR Recorders"]);
  assert.deepEqual(nvr.specs, { supportedCameraMP: { $gte: 6 } });
  assert.equal(nvr.compatibility.targetModel, "ds-2cd6086");
  const hdd = understandCatalogueQuery("هارد مناسب لجهاز تسجيل 32 قناة");
  assert.equal(hdd.category, "storage");
  assert.ok(hdd.compatibility);
  assert.equal(hdd.specs.channels, undefined);
});

test("SKU normalization preserves collisions and excludes model claims from descriptions", async () => {
  const { exactIdentifier, modelKeys, syncIdentityUpdate } = await import("../utils/catalogueIdentity.js");
  assert.equal(exactIdentifier("sku KS‑١٥٩٥٩٨").key, "ks159598");
  assert.equal(exactIdentifier("162338").key, "162338");
  const attrs = [{ name: "Model Number", value: "CAM‑XYZ38" }, { name: "Description", value: "CAM-FAKE1" }];
  assert.deepEqual(modelKeys(attrs), ["camxyz38"]);
  const update = { $set: { attributes: attrs, searchModels: ["camfake1"] } };
  syncIdentityUpdate(update);
  assert.deepEqual(update.$set.searchModels, ["camxyz38"]);
});
