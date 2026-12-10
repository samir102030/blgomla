import { createMeiliClient } from "./catalogueIndex.js";
import { websiteModelProvider } from "./supportBrain.js";

function deploymentTime() {
  const raw = process.env.BELGMLA_DEPLOYED_AT;
  const time = raw && Date.parse(raw);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

async function searchStatus(database) {
  if (process.env.CATALOGUE_SEARCH_ENGINE !== "meili") {
    return { engine: "mongo", state: database };
  }
  try {
    const engine = createMeiliClient({
      origin: process.env.MEILI_URL, key: process.env.MEILI_SEARCH_KEY, index: process.env.MEILI_INDEX,
    });
    const result = await engine.request(`/indexes/${engine.index}/search`, {
      method: "POST", body: { q: "", limit: 1, attributesToRetrieve: ["id"] },
    });
    if (!Array.isArray(result.hits)) throw new Error("Unexpected catalogue index response");
    return { engine: "meili", state: database };
  } catch {
    return { engine: "mongo", state: database, fallback: true };
  }
}

export async function systemStatus(database, identity) {
  const readiness = await database.ready().then(() => "available", () => "unavailable");
  const provider = websiteModelProvider();
  const enabled = process.env.SUPPORT_WEB_ENABLED === "1";
  return {
    ...identity,
    commit: process.env.VERCEL_GIT_COMMIT_SHA || process.env.BELGMLA_REVISION || "unknown",
    environment: process.env.BELGMLA_DEPLOYMENT_ENV || identity.env,
    deployedAt: deploymentTime(),
    database: readiness,
    search: await searchStatus(readiness),
    assistant: { provider: enabled ? provider : null, state: !enabled ? "disabled" : provider ? "configured" : "unconfigured" },
    ok: readiness === "available",
  };
}
