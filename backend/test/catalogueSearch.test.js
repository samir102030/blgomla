import test from "node:test";
import assert from "node:assert/strict";
import { catalogueSearch, productSearchClauses } from "../utils/catalogueSearch.js";

const title = "Hikvision DS-KH6110-WE1 Network Camera";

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
