import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { writeFile } from "node:fs/promises";
import { parse } from "@fast-csv/parse";

const [snapshotPath, planPath] = process.argv.slice(2);
if (!snapshotPath || !planPath) {
  throw new Error("Usage: node scripts/planCatalogueEnrichment.mjs snapshot.csv plan.json");
}

const glossary = new Map([
  ["Network Cables", "كابل شبكة"],
  ["Hard Drives", "قرص تخزين"],
  ["Network Switches", "سويتش شبكة"],
]);
const issues = new Map();
const proposals = [];
let rows = 0;
const ids = new Set();
const truthy = value => /^true$/i.test(value ?? "");

for await (const row of createReadStream(snapshotPath).pipe(parse({ headers: true }))) {
  if (!/^[0-9a-f]{24}$/i.test(row.id ?? "") || ids.has(row.id)) {
    throw new Error(`Missing or duplicate product ID on input row ${rows + 2}`);
  }
  ids.add(row.id);
  rows++;
  const missing = [];
  if (!row.name?.trim()) missing.push("name");
  if (!row.arabic_name?.trim()) missing.push("nameAr");
  if (!row.brand?.trim()) missing.push("brand");
  if (!row.category?.trim()) missing.push("category");
  if (!truthy(row.has_description)) missing.push("description");
  if (!truthy(row.has_images)) missing.push("images");
  if (!(Number(row.price) > 0)) missing.push("price");
  if (!(Number(row.attribute_count) > 0)) missing.push("attributes");
  if (!truthy(row.has_seo_title)) missing.push("seoTitle");
  if (!truthy(row.has_seo_description)) missing.push("seoDescription");
  if (truthy(row.exact_name_repeat)) missing.push("duplicateName");
  if (truthy(row.sku_repeat)) missing.push("duplicateSku");
  for (const field of missing) issues.set(field, (issues.get(field) ?? 0) + 1);
  if (!missing.length) continue;
  const before = { sku: row.sku, name: row.name, nameAr: row.arabic_name };
  const base = glossary.get(row.category);
  const candidate = base && !row.arabic_name?.trim() && row.name?.trim()
    ? `${base} — ${row.name.trim()}` : null;
  proposals.push({
    productId: row.id,
    before,
    beforeHash: createHash("sha256").update(JSON.stringify(before)).digest("hex"),
    flaggedFields: missing,
    source: { category: row.category, brand: row.brand },
    candidateNameAr: candidate,
    confidence: candidate ? "requires_category_and_title_review" : "insufficient_source",
    reviewState: "pending",
  });
}

const summary = {
  mode: "dry_run", rows, flags: Object.fromEntries(issues), flagged: proposals.length,
  generatedTitleCandidates: proposals.filter(row => row.candidateNameAr).length,
};
await writeFile(planPath, JSON.stringify({ summary, proposals }), { flag: "wx" });
console.log(JSON.stringify(summary));
