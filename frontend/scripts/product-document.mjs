const productionApi = "https://blgomla-api.vercel.app";
const productionShell = "https://www.belgmla.com/index.html";
const productionHosts = new Set(["belgmla.com", "www.belgmla.com", "inbox.belgmla.com", "blgomla.vercel.app",
  "blgomla-api.vercel.app", "blgomla-op3l.vercel.app"]);

export function productDocumentTarget(env) {
  const staging = env.BELGMLA_DEPLOYMENT_ENV === "staging";
  if (!staging && env.VERCEL_ENV !== "preview") return { origin: productionApi };
  const value = env.BELGMLA_STAGING_API_ORIGIN;
  try {
    const api = new URL(value);
    if (staging && api.protocol === "https:" && value === api.origin && !productionHosts.has(api.hostname)) {
      return { origin: api.origin, bypass: env.BELGMLA_STAGING_API_BYPASS };
    }
  } catch {
    // No production fallback for preview.
  }
  return null;
}

export async function productDocumentStatus(reference, target, fetchApi = fetch) {
  if (typeof reference !== "string" || !/^[\p{L}\p{M}\p{N}_-]{1,240}$/u.test(reference)) return 404;
  if (!target) return 503;
  const path = encodeURIComponent(reference);
  const route = /^[a-f0-9]{24}$/i.test(reference) ? path : `slug/${path}`;
  try {
    const headers = target.bypass ? { "x-vercel-protection-bypass": target.bypass } : undefined;
    const response = await fetchApi(new URL(`/api/products/${route}`, target.origin), {
      method: "HEAD", redirect: "error", cache: "no-store", headers, signal: AbortSignal.timeout(3500),
    });
    if (response.status === 200 || response.status === 404) return response.status;
  } catch {
    // Treat timeouts and upstream protection failures as unavailable.
  }
  return 503;
}

export async function loadProductShell(readBundledShell, env, fetchShell = fetch) {
  try {
    return await readBundledShell();
  } catch (error) {
    // The static output can be deployed separately from this Vercel function.
    if (env.VERCEL_ENV !== "production" || env.BELGMLA_DEPLOYMENT_ENV === "staging") throw error;
  }
  const response = await fetchShell(productionShell, {
    redirect: "error", signal: AbortSignal.timeout(2500),
  });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) {
    throw new Error("Storefront shell unavailable");
  }
  const shell = await response.text();
  if (!shell.includes('<div id="root">')) throw new Error("Unexpected storefront shell");
  return shell;
}

export async function serveProductDocument(req, res, reference, target, readShell) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return res.setHeader("Allow", "GET, HEAD").status(405).end();
  }
  const status = await productDocumentStatus(reference, target);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (status === 404) res.setHeader("X-Robots-Tag", "noindex");
  if (status === 503) res.setHeader("Retry-After", "5");
  if (req.method === "HEAD") return res.status(status).end();
  try {
    return res.status(status).send(await readShell());
  } catch {
    if (status === 404) {
      return res.status(404).send('<!doctype html><html lang="en"><title>Product not found</title><h1>Product not found</h1><a href="/products">Browse products</a>');
    }
    res.setHeader("Retry-After", "5");
    return res.status(503).send("<!doctype html><title>Temporarily unavailable</title><h1>Temporarily unavailable</h1>");
  }
}
