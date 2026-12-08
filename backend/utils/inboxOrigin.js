const liveOrigin = "https://inbox.belgmla.com";

export function inboxOrigin(env = process.env) {
  if (env.BELGMLA_DEPLOYMENT_ENV !== "staging" && env.VERCEL_ENV !== "preview") return liveOrigin;
  const configured = env.BELGMLA_STAGING_INBOX_ORIGIN;
  try {
    const url = new URL(configured);
    const liveHosts = new Set(["inbox.belgmla.com", "belgmla.com", "www.belgmla.com", "blgomla-op3l.vercel.app",
      "blgomla.vercel.app", "blgomla-api.vercel.app"]);
    if (env.BELGMLA_DEPLOYMENT_ENV === "staging" && url.protocol === "https:" &&
        configured === url.origin && !liveHosts.has(url.hostname)) return configured;
  } catch {
    // A missing staging origin disables Inbox browser writes.
  }
  return null;
}
