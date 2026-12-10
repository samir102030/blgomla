import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";

const upstreamPort = Number(process.argv[2]);
assert(Number.isInteger(upstreamPort) && upstreamPort >= 1024 && upstreamPort <= 65535, "Supply a local MongoDB port");
assert(!process.env.VERCEL && !process.env.MONGO_URI && !process.env.STAGING_MONGO_URI, "Run with a clean local environment");

const name = `belgmla_rc3_recovery_${randomUUID().replaceAll("-", "")}`;
const sockets = new Set();
let reachable = false;
const proxy = net.createServer(socket => {
  if (!reachable) return socket.destroy();
  const upstream = net.connect(upstreamPort, "127.0.0.1");
  for (const side of [socket, upstream]) {
    sockets.add(side);
    side.on("error", () => side.destroy());
    side.on("close", () => {
      sockets.delete(side);
      socket.destroy();
      upstream.destroy();
    });
  }
  socket.pipe(upstream).pipe(socket);
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
process.env.MONGO_URI = `mongodb://127.0.0.1:${proxy.address().port}/${name}?directConnection=true`;

let api;
const results = [];
try {
  const { default: app } = await import("../app.js");
  api = app.listen(0, "127.0.0.1");
  await once(api, "listening");
  const origin = `http://127.0.0.1:${api.address().port}`;

  async function probe(label, path, expected) {
    const startedAt = performance.now();
    const response = await fetch(origin + path, { signal: AbortSignal.timeout(12_000) });
    const body = await response.json();
    assert.equal(response.status, expected, label);
    assert.equal(response.headers.get("cache-control"), "no-store", label);
    results.push({ label, status: response.status, uptime: body.uptime, ms: Math.round(performance.now() - startedAt) });
    return { response, body };
  }

  await probe("cold liveness is independent", "/api/v1/live", 200);
  const initialReady = probe("concurrent initialization waits for Mongo", "/api/v1/ready", 200);
  await sleep(350);
  reachable = true;
  const first = await initialReady;
  assert.equal(first.body.db, "connected");
  assert.equal(mongoose.connection.db.databaseName, name);
  const driver = mongoose.connection.getClient();
  const collection = mongoose.connection.db.collection("continuity");
  const acknowledged = await collection.insertOne({ _id: "before", count: 1 });
  assert(acknowledged.acknowledged);

  reachable = false;
  for (const socket of sockets) socket.destroy();
  const failed = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    probe(`warm readiness during outage ${i + 1}`, "/api/v1/ready", 503)));
  for (const result of failed) {
    assert.equal(result.body.db, "unavailable");
    assert.equal(result.response.headers.get("retry-after"), "5");
  }
  await probe("warm storefront reports outage", "/api/products/storefront?limit=1", 503);
  await probe("warm liveness survives outage", "/api/v1/live", 200);
  reachable = true;

  const deadline = Date.now() + 20_000;
  let recovered;
  while (Date.now() < deadline) {
    const response = await fetch(origin + "/api/v1/ready");
    const body = await response.json();
    if (response.ok) { recovered = body; break; }
    assert.equal(response.status, 503);
    await sleep(250);
  }
  assert(recovered, "Mongo should recover in the warm instance");
  assert(recovered.uptime >= first.body.uptime);
  assert.equal(mongoose.connection.getClient(), driver, "The MongoClient and its pool must be reused");
  const write = await collection.insertOne({ _id: "after", count: 1 });
  assert(write.acknowledged);
  assert.deepEqual(await collection.find().sort({ _id: 1 }).toArray(), [
    { _id: "after", count: 1 },
    { _id: "before", count: 1 },
  ]);
  await probe("legacy health alias recovers", "/api/v1/health", 200);
  results.push({ label: "same connection, persisted pre-outage write, and one acknowledged post-outage write", status: "passed" });
  const writes = Array.from({ length: 10 }, (_, i) => collection.updateOne(
    { _id: `operation-${i}` }, { $setOnInsert: { count: 1 } }, { upsert: true },
  ));
  const reads = Array.from({ length: 8 }, () => collection.findOne({ _id: "before" }));
  const verified = await Promise.all([...reads, ...writes]);
  assert(verified.slice(0, reads.length).every(row => row?.count === 1));
  await Promise.all(Array.from({ length: 10 }, (_, i) => collection.updateOne(
    { _id: `operation-${i}` }, { $setOnInsert: { count: 1 } }, { upsert: true },
  )));
  assert.equal(await collection.countDocuments({ count: 1 }), 12);
  results.push({ label: "eight concurrent reads and ten writes recovered, and replay did not duplicate any writes", status: "passed" });
  await mongoose.connection.dropDatabase();
} finally {
  console.log(JSON.stringify(results));
  await mongoose.disconnect();
  api?.close();
  proxy.close();
}
