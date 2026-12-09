import assert from "node:assert/strict";
import test from "node:test";
import { productModelProposal } from "../utils/productIntelligence.js";
import { assessCompatibility } from "../utils/compatibilityEvidence.js";

test("the extraction queue keeps ambiguous offers and excludes a bare SKU or a measurement", () => {
  assert.equal(productModelProposal({ model: "256 GB", sku: "ABC-1000", name: "HDD ABC-1000 256 GB" }).proposed, null);
  assert.equal(productModelProposal({ model: "AX12", attributes: [{ name: "Part Number", value: "AX15" }] }).status, "conflicting");
  const sourced = productModelProposal({ name: "Switch ZB-1008 Rev 2", attributes: [{ name: "Model", value: "ZB-1008" }] });
  assert.equal(sourced.proposed.source, "attributes.Model");
  assert.equal(sourced.hardwareRevision, "2");
});

const offer = (model, entries) => ({ model, facts: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, {
  value, status: "verified", source: "test-fact",
}])) });

test("PoE confirmation requires standards, port count, total and per-port power", () => {
  const network = offer("test-receiver", { poeStandards: ["802.3at"], poePorts: 8, perPortWatts: 30, poeWatts: 110 });
  const target = { poeStandard: "802.3at", devices: 8, requiredPerPortWatts: 10, requiredTotalWatts: 80 };
  assert.equal(assessCompatibility("camera-poe", network, offer("test-target", target)).status, "verified");
  assert.equal(assessCompatibility("camera-poe", network, offer("test-target", { ...target, devices: 9 })).status, "incompatible");
  delete target.requiredTotalWatts;
  assert.equal(assessCompatibility("camera-poe", network, offer("test-target", target)).status, "potential");
  assert.equal(assessCompatibility("camera-poe", network, { brand: "test-receiver" }).status, "insufficient");
});
