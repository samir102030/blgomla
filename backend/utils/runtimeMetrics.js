import { performance } from "node:perf_hooks";

const cutoffs = [5, 10, 25, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 30_000];
const minutes = new Map();
let firstRequest = true;

export function observeRuntime(req, res, next) {
  const started = performance.now();
  const cold = firstRequest;
  firstRequest = false;
  const api = req.path.startsWith("/api/");
  res.once("finish", () => {
    const duration = performance.now() - started;
    const minute = Math.floor(Date.now() / 60_000);
    let counters = minutes.get(minute);
    if (!counters) {
      counters = { total: 0, errors: 0, coldStarts: 0, histogram: Array(cutoffs.length + 1).fill(0) };
      minutes.set(minute, counters);
      for (const key of minutes.keys()) if (key <= minute - 15) minutes.delete(key);
    }
    counters.total++;
    counters.errors += Number(res.statusCode >= 500);
    counters.coldStarts += Number(cold);
    const index = cutoffs.findIndex(value => duration <= value);
    if (api && process.env.BELGMLA_OBSERVABILITY_LOGS === "1") {
      // Keep endpoint URLs, query text and user identifiers out of the log drain.
      console.info(JSON.stringify({ event: "api_request", at: Date.now(), status: res.statusCode,
        durationMs: Math.round(duration), cold }));
    }
    counters.histogram[index < 0 ? cutoffs.length : index]++;
  });
  next();
}

export function runtimeMetrics() {
  const now = Math.floor(Date.now() / 60_000);
  const totals = { requests: 0, errors: 0, coldStarts: 0 };
  const histogram = Array(cutoffs.length + 1).fill(0);
  for (const [minute, value] of minutes) {
    if (minute <= now - 15) continue;
    totals.requests += value.total;
    totals.errors += value.errors;
    totals.coldStarts += value.coldStarts;
    value.histogram.forEach((count, index) => { histogram[index] += count; });
  }
  let collected = 0;
  const target = Math.ceil(totals.requests * .95);
  const index = target ? histogram.findIndex(count => (collected += count) >= target) : -1;
  return { scope: "current_process", windowMinutes: 15, uptimeSeconds: Math.round(process.uptime()),
    ...totals, http5xxRate: totals.requests ? totals.errors / totals.requests : null,
    p95UpperMs: cutoffs[index] ?? null, p95ExceedsMaxBucket: index === cutoffs.length };
}
