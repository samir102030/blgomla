import assert from "node:assert/strict";
import test from "node:test";
import { catalogueProductType, deviceExclusion } from "../utils/catalogueProductType.js";
import { findCatalogueTitles, findTitlePrefixes, titleIndex } from "../utils/catalogueTitleIndex.js";

function catalogue(products) {
  const documents = products.map(row => ({ _id: row._id, ...titleIndex(row) }));
  return {
    db: { db: { collection: () => ({ find(query) {
      const [field, operators] = Object.entries(query)[0];
      const values = operators.$in ?? operators.$all;
      return { limit: n => ({ toArray: async () => documents.filter(doc => operators.$in
        ? values.some(value => doc[field].includes(value))
        : values.every(value => doc[field].includes(value))).slice(0, n) }) };
    } }) } },
    find: scope => ({ select: () => ({ lean: async () => products.filter(row => row.visible && scope._id.$in.includes(row._id)) }) }),
  };
}

test("candidate matching preserves numbers, including decimals and fractions", async () => {
  const products = catalogue([
    { _id: "fraction", name: "Ceiling camera F2 1/2 inch", visible: true },
    { _id: "diode", name: "P6KE68A", visible: true },
  ]);
  assert.deepEqual(await findCatalogueTitles(products, "titles", "P6KE68A", {}), ["diode"]);
  assert.deepEqual(await findCatalogueTitles(products, "titles", "Ceilling camera F2 1/2 inch", {}, { fuzzy: true }), ["fraction"]);
  assert.deepEqual(await findCatalogueTitles(products, "titles", "Ceilling camera F2 1.2 inch", {}, { fuzzy: true }), []);
  assert.deepEqual(await findCatalogueTitles(products, "titles", "Ceilling camera F3 1/2 inch", {}, { fuzzy: true }), []);
});

test("ambiguous corrections and hidden autocomplete hits are suppressed", async () => {
  const products = catalogue([
    { _id: "matte", name: "Matte Camera Q4", visible: true },
    { _id: "mates", name: "Mates Camera Q4", visible: true },
    { _id: "hidden", name: "Camera Q410", visible: false },
  ]);
  assert.deepEqual(await findCatalogueTitles(products, "titles", "Mate Camera Q4", {}, { fuzzy: true }), []);
  assert.deepEqual(await findTitlePrefixes(products, "titles", "came q4", {}), ["matte", "mates"]);
});

test("explicit spare parts are excluded without disqualifying device specifications", () => {
  assert.deepEqual(catalogueProductType({ name: "Used N5050 Laptop Housing" }), { kind: "usedSparePart", role: "laptopPart" });
  assert.equal(catalogueProductType({ name: "HP Elitebook laptop 14 inch with 3-cell battery" }).role, null);
  assert.equal(catalogueProductType({ name: "Toner Cartridge CE285A" }).role, "printerConsumable");
  assert.equal(catalogueProductType({ name: "NVR with HDD support" }).role, null);
  assert.ok(deviceExclusion("gaming laptop under 15000", "laptop").$nor.length);
  assert.equal(deviceExclusion("replacement housing", "laptop"), null);
  assert.ok(deviceExclusion("عايز access point", "accessPoint").$nor.length);
  assert.equal(deviceExclusion("access point or range extender", "accessPoint"), null);
  assert.equal(deviceExclusion("Access Points & Range Extenders", "accessPoint"), null);
});
