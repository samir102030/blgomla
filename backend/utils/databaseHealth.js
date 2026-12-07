import { captureException } from "./sentry.js";

export function databaseErrorCategory(error) {
  const errors = [error, error?.cause, ...[...(error?.reason?.servers?.values?.() ?? [])].map(server => server.error)];
  const codes = errors.map(item => item?.code);
  if (codes.includes("MONGO_CONFIG_MISSING")) return "configuration";
  if (codes.some(code => [13, 18, 8000].includes(code))) return "authentication";
  if (codes.some(code => ["ENOTFOUND", "EAI_AGAIN", "ENODATA"].includes(code))) return "dns";
  if (codes.some(code => ["ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "ETIMEDOUT"].includes(code))) return "network";
  if (errors.some(item => /network/i.test(item?.name ?? ""))) return "network";
  if (errors.some(item => /timeout|selection/i.test(item?.name ?? ""))) return "timeout";
  return "unavailable";
}

let lastFailure = 0;
function reportFailure(error, phase) {
  const now = Date.now();
  if (now - lastFailure < 30_000) return;
  lastFailure = now;
  const category = databaseErrorCategory(error);
  console.error(JSON.stringify({ event: "database_unavailable", phase, category }));
  // Forward a generated message, excluding the driver's URI, host and stack.
  captureException(new Error(`Database unavailable (${category})`), { phase, category });
}

export function createDatabaseHealth({ connect, seed, report = reportFailure }) {
  let roleSeed;
  let readiness;

  async function ensure() {
    let connection;
    try {
      connection = await connect();
      roleSeed ??= Promise.resolve().then(seed).catch(error => {
        roleSeed = undefined;
        throw error;
      });
      await roleSeed;
      return connection;
    } catch (error) {
      report(error, connection ? "role_bootstrap" : "connect");
      throw error;
    }
  }

  function ready() {
    if (readiness) return readiness;
    readiness = (async () => {
      const { connection } = await ensure();
      try {
        await connection.db.command({ ping: 1 }, { timeoutMS: 2500 });
      } catch (error) {
        report(error, "readiness_ping");
        throw error;
      }
    })().finally(() => {
      readiness = undefined;
    });
    return readiness;
  }

  return { ensure, ready };
}
