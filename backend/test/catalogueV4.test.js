import test from "node:test";
import assert from "node:assert/strict";
import { catalogueAttributeSchema, componentClaims } from "../utils/catalogueUnits.js";
import { evaluateCompatibility, compatibilityRelations } from "../utils/catalogueCompatibility.js";
import { titleIndex } from "../utils/catalogueTitleIndex.js";
import { understandCatalogueV3 } from "../utils/catalogueV3.js";

test("normalizes electronic units without conflating magnitude and capacity", () => {
  assert.deepEqual(componentClaims("مقاومة ٥٦ أوم ١/٤ وات 5%", "resistor"), { resistanceOhms: 56, resistorWatts: 0.25, tolerancePct: 5 });
  assert.equal(componentClaims("220 kΩ", "resistor").resistanceOhms, 220000);
  assert.equal(componentClaims("56 kOhm", "resistor").resistanceOhms, 56000);
  assert.equal(componentClaims("2.1 Ah", "battery").batteryCapacity, 2100);
  assert.equal(componentClaims("2000 mAh", "battery").batteryCapacity, 2000);
  assert.deepEqual(componentClaims("1.5 μF 25V", "capacitor"), { capacitancePF: 1500000, voltage: 25 });
  assert.equal(catalogueAttributeSchema("Toner Cartridges").family, "print");
});

test("different numerical titles do not share exact or fuzzy signatures", () => {
  const a = titleIndex({name: "resistor unit 56 ohm"});
  const b = titleIndex({name: "resistor unit 56 kohm"});
  assert.notDeepEqual(a.titleKeys,b.titleKeys);
  const c = titleIndex({name: "resistor unit 57 ohm"});
  assert.ok(a.typoKeys.every(key => !c.typoKeys.includes(key)));
});

test("typed compatibility requires exact reviewed linkage and complete checks", () => {
  assert.equal(compatibilityRelations.length,13);
  const psu = { model: "P1", facts: { voltage: {value: 12}, currentA: {value: 4}, connector: {value: "5.5mm"}, polarity: {value: "+"} } };
  const target = { model: "T2", facts: { voltage: {value: 12}, currentA: {value: 2}, connector: {value: "5.5mm"}, polarity: {value: "+"} } };
  assert.equal(evaluateCompatibility("power-device",psu,target).status,"insufficientEvidence");
  psu.facts.compatibleWith = { value: ["T2"] };
  assert.equal(evaluateCompatibility("power-device",psu,target).status,"verified");
  target.facts.voltage = { value: 19 };
  assert.equal(evaluateCompatibility("power-device",psu,target).status,"incompatible");
});

test("model dimensions never leak into parsed technical quantities", () => {
  const old = process.env.CATALOGUE_SEARCH_V4;
  process.env.CATALOGUE_SEARCH_V4 = "true";
  try {
    assert.deepEqual(understandCatalogueV3("8 PoE ports switch TL-SG1210MP").specs, { poePorts: 8 });
  } finally {
    if (old === undefined) delete process.env.CATALOGUE_SEARCH_V4;
    else process.env.CATALOGUE_SEARCH_V4 = old;
  }
});
