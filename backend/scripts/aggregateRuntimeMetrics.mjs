import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const files = process.argv.slice(2);
if (!files.length) throw new Error("Usage: aggregateRuntimeMetrics.mjs runtime.log [other-instance.log]");
const minute = new Map();
const cutoff = Date.now() - Number(process.env.METRIC_WINDOW_MINUTES || 60) * 60_000;
const durations = [];
let errors = 0;
let coldStarts = 0;
for (const file of files) {
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    let row;
    try {
      row = JSON.parse(line);
      // Vercel drains can put the console message inside a JSON record.
      if (typeof row.message === "string") row = JSON.parse(row.message);
    } catch { continue; }
    const { event, at, status, durationMs, cold } = row ?? {};
    if (event !== "api_request" || !Number.isInteger(status) || !Number.isFinite(at) ||
        !Number.isFinite(durationMs) || durationMs < 0 || at < cutoff) continue;
    const key = new Date(Math.floor(at / 60_000) * 60_000).toISOString();
    const counts = minute.get(key) ?? { requests: 0, errors: 0 };
    counts.requests++;
    counts.errors += Number(status >= 500);
    minute.set(key, counts);
    errors += Number(status >= 500);
    coldStarts += Number(cold === true);
    durations.push(durationMs);
  }
}
durations.sort((a, b) => a - b);
console.log(JSON.stringify({ inputs: files.length, requests: durations.length, errors, coldStarts,
  errorRate: durations.length ? errors / durations.length : null, p95Ms: durations[Math.ceil(durations.length * .95) - 1] ?? null,
  minutes: Object.fromEntries([...minute].sort(([a], [b]) => a.localeCompare(b))) }, null, 2));
