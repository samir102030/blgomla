import { performance } from "node:perf_hooks";

export function catalogueTiming(res) {
  const enabled = process.env.CATALOGUE_SERVER_TIMING === "1" && process.env.VERCEL_ENV !== "production";
  if (!enabled) return { start: () => () => {}, send: value => res.json(value) };
  const started = performance.now();
  const metrics = new Map();
  const start = name => {
    const time = performance.now();
    return () => metrics.set(name, (metrics.get(name) ?? 0) + performance.now() - time);
  };
  function send(value) {
    const finishEncoding = start("serialize");
    const originalSend = res.send;
    res.send = function sendMeasured(body) {
      res.send = originalSend;
      finishEncoding();
      metrics.set("total", performance.now() - started);
      res.set("Server-Timing", [...metrics].map(([key, value]) => `${key};dur=${value.toFixed(2)}`).join(", "));
      return originalSend.call(this, body);
    };
    return res.json(value);
  }
  return { start, send };
}
