import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import { databaseTarget } from "../utils/databaseTarget.js";
import { databaseErrorCategory } from "../utils/databaseHealth.js";

mongoose.set("strictQuery", true);
mongoose.set("bufferCommands", false);

// `collection` is a reserved schema pathname in Mongoose. We use it
// intentionally on the User model. Silence the noisy boot warning.
process.removeAllListeners("warning");
process.on("warning", (warning) => {
  if (
    warning.name === "MongooseWarning" &&
    /reserved schema pathname/i.test(warning.message)
  ) {
    return;
  }
  console.warn(warning);
});

// One unhandled-rejection logger per process. Without this, a stray
// `.then(...)` with no `.catch` silently swallows DB errors.
if (!globalThis.__rejectHandlerInstalled) {
  globalThis.__rejectHandlerInstalled = true;
  process.on("unhandledRejection", () => {
    console.error("[unhandledRejection] unhandled promise rejection");
  });
}

const state = globalThis.__belgmlaMongo ??= {
  pending: null,
  listening: false,
  driverActive: false,
  instance: randomUUID(),
  outageStarted: null,
  lastDriverEvents: new Map(),
};

function logLifecycle(event, details = {}) {
  console.info(JSON.stringify({
    event,
    instance: state.instance,
    uptimeSeconds: Math.floor(process.uptime()),
    ...details,
  }));
}

function watchDriver(client) {
  const report = (event, details = {}) => {
    const now = Date.now();
    const last = state.lastDriverEvents.get(event);
    if (last !== undefined && now - last < 30_000) return;
    state.lastDriverEvents.set(event, now);
    logLifecycle(event, details);
  };

  client.on("connectionPoolCleared", () => report("mongo_pool_cleared"));
  client.on("connectionCheckOutFailed", ({ reason }) => {
    const category = ["timeout", "connectionError", "poolClosed"].includes(reason) ? reason : "other";
    report("mongo_checkout_failed", { category });
  });
  client.on("serverHeartbeatFailed", ({ failure }) => {
    report("mongo_heartbeat_failed", { category: databaseErrorCategory(failure) });
  });
}

if (!state.listening) {
  state.listening = true;
  mongoose.connection.on("connected", () => {
    state.driverActive = true;
    if (state.outageStarted === null) return logLifecycle("mongo_connected");
    logLifecycle("mongo_reconnected", { outageMs: Date.now() - state.outageStarted });
    state.outageStarted = null;
  });
  mongoose.connection.on("close", () => { state.driverActive = false; });
  mongoose.connection.on("disconnected", () => {
    if (!state.driverActive || state.outageStarted !== null) return;
    state.outageStarted = Date.now();
    logLifecycle("mongo_disconnected");
  });
  // Request/bootstrap checks report categorized errors, without logging driver
  // messages that can contain deployment details.
  mongoose.connection.on("error", () => {});
}

export default function connectDB() {
  if (state.pending) return state.pending;
  if (mongoose.connection.readyState === 1) return Promise.resolve(mongoose);

  let target;
  try {
    target = databaseTarget();
  } catch (error) {
    return Promise.reject(error);
  }

  // The driver monitors topology after the first successful connection. Let
  // that same client recover from transient loss instead of creating a new pool
  // on every request while the replica set is electing a primary.
  const client = mongoose.connection.getClient();
  const connect = state.driverActive && client
    ? client.db().command({ ping: 1 }, { timeoutMS: 2500 }).then(() => mongoose)
    : mongoose.connect(target.uri, {
        ...(target.dbName ? { dbName: target.dbName } : {}),
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 8000,
        socketTimeoutMS: 45000,
        maxPoolSize: 5,
        waitQueueTimeoutMS: 2500,
        minPoolSize: 0,
        maxIdleTimeMS: 30000,
        retryWrites: true,
        retryReads: true,
        heartbeatFrequencyMS: 10000,
      }).then(connection => {
        watchDriver(connection.connection.getClient());
        return connection;
      });

  // Keep only the in-flight attempt; a resolved handshake is not a health
  // signal. Always release it after success or failure.
  state.pending = connect.finally(() => {
    state.pending = null;
  });
  return state.pending;
}
