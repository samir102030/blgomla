import assert from "node:assert/strict";
import test from "node:test";
import { buildKnowledgeDocument, classifyKnowledge, containsModel, poeCapacity } from "../utils/catalogueKnowledge.js";
import { parseTechnicalFilter, understandCatalogueV3 } from "../utils/catalogueV3.js";

const date = new Date("2026-12-08");
const product = { _id: "fixture", name: "TP-Link TL-SG1008P PoE+ switch", sku: "FIXTURE-1", category: "poe" };
const claim = (value) => ({
  sku: product.sku, model: "TL-SG1008P", type: "manufacturer", locator: "Specifications",
  url: "https://www.tp-link.com/en/business-networking/unmanaged-switch/tl-sg1008p/",
  checkedAt: date, specs: { poePorts: value, ports: 8 },
});
const classify = (row, doc, requirements, compatibility) => classifyKnowledge(row, doc, requirements, compatibility);

test("V3 distinguishes eight PoE ports from eight total and numeric thresholds", () => {
  assert.deepEqual(understandCatalogueV3("8 port PoE switch").specs, { poePorts: 8 });
  assert.deepEqual(understandCatalogueV3("سويتش ٨ منافذ PoE مش ٨ منافذ إجمالي").specs, { poePorts: 8 });
  assert.deepEqual(understandCatalogueV3("كاميرا 4 ميجا أو أعلى").specs, { resolutionMP: { $gte: 4 } });
  assert.equal(understandCatalogueV3("كاميرا أقل من 1500 مش أكتر").maxPriceExclusive, true);
});

test("buyer constraints and non-shopping intents are routed independently", () => {
  assert.equal(understandCatalogueV3("كاميرا مش واي فاي").specs.wifi, false);
  assert.equal(understandCatalogueV3("لابتوب من غير كارت شاشة خارجي").specs.dedicatedGPU, false);
  assert.equal(understandCatalogueV3("laptop with 16GB RAM").category, "laptop");
  const preferred = understandCatalogueV3("laptop for work, preferably dedicated GPU");
  assert.equal(preferred.specs.dedicatedGPU, undefined);
  assert.equal(preferred.preferences.dedicatedGPU, true);
  assert.equal(understandCatalogueV3("راوتر يكون أحسن من Archer C54").intent, "comparison");
  assert.equal(understandCatalogueV3("ازاي أظبط كاميرا مراقبة").intent, "support");
  assert.equal(understandCatalogueV3("شريحة مقارنة LM2901N"), null);
  assert.equal(understandCatalogueV3("هارد مناسب لـNVR 32 قناة").intent, "compatibility");
  assert.equal(understandCatalogueV3("motherboard compatible with CPU model BX-7000").category, "motherboard");
  assert.equal(understandCatalogueV3("access point compatible with router model RT-500").category, "accessPoint");
  assert.equal(understandCatalogueV3("SFP module works with switch model XY-1000").category, "sfpModule");
});

test("manufacturer claims are identity-bound and contradictory reviewed claims cannot match", () => {
  const document = buildKnowledgeDocument(product, [claim(4)], date);
  assert.equal(classify(product, document, { poePorts: 8 }).classification, "alternative");
  assert.equal(classify(product, document, { poePorts: 4 }).classification, "verified");
  assert.equal(classify({ ...product, name: product.name + " (new)" }, document, { poePorts: 4 }).classification, "noEvidence");
  const conflicted = buildKnowledgeDocument(product, [claim(4), claim(8)], date);
  assert.equal(conflicted.claims.poePorts.verificationStatus, "conflicting");
  assert.notEqual(classify(product, conflicted, { poePorts: 8 }).classification, "verified");
  assert.equal(containsModel("TP-Link TL-SG1008PE", "TL-SG1008P"), false);
  assert.throws(() => buildKnowledgeDocument(product, [{ ...claim(8), url: "https://abc.tp-link.com.example/specs" }], date));
});

test("title claims are useful leads but cannot verify a result", () => {
  const row = { ...product, name: "Demo Switch 8 Ports PoE" };
  const document = buildKnowledgeDocument(row, [], date);
  const result = classify(row, document, { poePorts: 8 });
  assert.equal(result.classification, "potential");
  assert.deepEqual(result.missing, ["poePorts"]);
});

test("PoE compatibility requires capacity, budget, per-port watts, protocol and uplink", () => {
  const values = { poePorts: 8, poeWatts: 64, perPortWatts: 15.4, poeStandard: ["802.3af"], uplinkGbps: 1 };
  const get = field => values[field];
  const setup = { cameraCount: 8, cameraWatts: 7, cameraMbps: 25, poeStandard: "802.3af" };
  assert.equal(poeCapacity(get, setup), true);
  assert.equal(poeCapacity(get, { ...setup, cameraWatts: 9 }), false);
  assert.equal(poeCapacity(get, { ...setup, cameraMbps: 200 }), false);
  assert.equal(poeCapacity(get, { ...setup, cameraMbps: undefined }), undefined);
  assert.equal(poeCapacity(get, { ...setup, poeStandard: "802.3bt" }), false);
  assert.equal(poeCapacity(get, { cameraCount: 9 }), false);
});

test("technical filters use only known fields and bounded scalar values", () => {
  assert.deepEqual(parseTechnicalFilter("poePorts:8"), { field: "poePorts", value: 8 });
  assert.deepEqual(parseTechnicalFilter("wifi:false"), { field: "wifi", value: false });
  assert.equal(parseTechnicalFilter("__proto__:4"), null);
  assert.equal(parseTechnicalFilter(["poePorts:8"]), null);
});
