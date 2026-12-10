import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";

const [manifest, resultFile] = process.argv.slice(2);
const origin = new URL(process.env.BELGMLA_VALIDATION_ORIGIN ?? "http://127.0.0.1:5100");
if (!manifest || !resultFile || origin.hostname !== "127.0.0.1" || origin.protocol !== "http:") {
  throw new Error("Use a frozen manifest, results path and local validation harness");
}
const buffer = readFileSync(manifest);
const checksum = createHash("sha256").update(buffer).digest("hex");
const cases = buffer.toString().trim().split("\n").map(JSON.parse);
const metadata = resultFile + ".manifest";
const wanted = new Map(cases.map(test => [test.id, test]));
if (existsSync(metadata)) {
  if (readFileSync(metadata, "utf8") !== checksum) throw new Error("Manifest changed since the run started");
} else writeFileSync(metadata, checksum, { flag: "wx" });
const done = new Set();
if (existsSync(resultFile)) {
  const records = readFileSync(resultFile, "utf8").split("\n");
  const valid = [];
  for (let i = 0; i < records.length; i++) {
    const line = records[i];
    if (!line) continue;
    try {
      const { id } = JSON.parse(line);
      if (!wanted.has(id) || done.has(id)) throw new Error("Duplicate or unknown result");
      done.add(id);
      valid.push(line);
    } catch (error) {
      if (!(error instanceof SyntaxError) || i !== records.length - 1) throw error;
      writeFileSync(resultFile, valid.join("\n") + "\n");
    }
  }
}
const health = await fetch(new URL("/health", origin)).then(response => response.json());
if (health.ready !== true || health.profile !== "loopback-controller-validation" || !/^belgmla_staging_/.test(health.database)) throw new Error("Wrong harness");
const workers = Math.min(12, Math.max(1, Number(process.env.BELGMLA_VALIDATION_CONCURRENCY || 8)));
const fd = openSync(resultFile, "a");
const judgement = (test, data) => {
  const e = test.expected;
  const ids = data.data.map(p => p._id);
  const relevant = e.ids ? new Set(e.ids) : null;
  const metrics = relevant ? {
    top1: Number(relevant.has(ids[0])),
    precision5: ids.filter(id => relevant.has(id)).length / 5,
    recall5: ids.filter(id => relevant.has(id)).length / relevant.size,
    mrr: ids.some(id => relevant.has(id)) ? 1 / (ids.findIndex(id => relevant.has(id)) + 1) : 0,
    ndcg: ids.reduce((sum, id, i) => sum + (relevant.has(id) ? 1 / Math.log2(i + 2) : 0), 0)
      / Array.from({ length: Math.min(5, relevant.size) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0),
  } : {};
  const violations = new Set();
  const rows = data.data;
  if (e.maxPrice !== undefined && rows.some(p => p.price > e.maxPrice || p.price <= 0)) violations.add("price");
  if (e.stock && rows.some(p => !(p.stock > 0))) violations.add("stock");
  if (e.kind === "filter" && e.category && rows.some(p => p.category?._id !== e.category)) violations.add("category");
  if (e.brand && rows.some(p => p.brand?._id !== e.brand)) violations.add("brand");
  if (e.sort === "price_asc" && rows.some((p, i) => i && p.price < rows[i - 1].price)) violations.add("sort");
  if (e.sort === "price_desc" && rows.some((p, i) => i && p.price > rows[i - 1].price)) violations.add("sort");
  if (e.kind === "category" && rows.length && rows[0].category?._id !== e.category) violations.add("wrong_category_top1");
  if (e.kind === "official" && metrics.top1 && !data.searchDetails?.knowledge?.counts?.verified) violations.add("unverified_technical_match");
  let reason = [...violations][0];
  if (!reason) {
    if (e.kind === "unknown") return { status: "UNVERIFIED", reason: "insufficient_ground_truth", metrics, violations: [] };
    if (e.kind === "empty" && data.total) reason = "expected_no_results";
    else if (e.kind !== "empty" && !rows.length) reason = "no_result_for_known_catalogue_case";
    else if (relevant && !metrics.top1) reason = metrics.recall5 ? "ranking" : "expected_reference_missing";
  }
  return { status: reason ? "FAIL" : "PASS", reason, metrics, violations: [...violations] };
};
async function execute(test) {
  const t = performance.now();
  try {
    const url = new URL("/api/products/storefront", origin);
    url.search = new URLSearchParams({ search: test.q, limit: 5, sortBy: "relevance", ...test.params });
    const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.data)) return { id: test.id, status: "FAIL", reason: `http_${response.status}`, latencyMs: performance.now() - t };
    return {
      id: test.id, http: response.status, latencyMs: Number((performance.now() - t).toFixed(2)),
      total: data.total, actual: data.data.map(p => p._id),
      verified: data.searchDetails?.knowledge?.counts?.verified ?? null,
      potential: data.searchDetails?.knowledge?.counts?.potential ?? null,
      displayedPotential: data.searchDetails?.knowledge?.potential?.length ?? null,
      clarification: data.searchDetails?.clarification ?? null,
      ...judgement(test, data),
    };
  } catch (error) {
    return { id: test.id, status: "FAIL", reason: `transport_${error.name}`, latencyMs: performance.now() - t };
  }
}
try {
  for (const batch of [...new Set(cases.map(test => test.batch))]) {
    const pending = cases.filter(test => test.batch === batch && !done.has(test.id));
    let i = 0;
    await Promise.all(Array.from({ length: workers }, async () => {
      while (i < pending.length) {
        const record = await execute(pending[i++]);
        writeSync(fd, JSON.stringify(record) + "\n");
        done.add(record.id);
      }
    }));
    fsyncSync(fd);
    console.log(JSON.stringify({ batch, executed: done.size, total: cases.length }));
  }
} finally { closeSync(fd); }
