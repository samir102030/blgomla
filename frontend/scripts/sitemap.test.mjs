import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("sitemap uses the public origin, pages the catalogue and preserves the last good output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "belgmla-sitemap-"));
  const visited = [];
  let unavailable = false;
  let invalidTree = false;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const page = Number(url.searchParams.get("page"));
    const item = (id, slug) => ({ _id: id, slug, isActive: true, approvalStatus: "approved" });
    let body = invalidTree && url.pathname.endsWith("/categories/tree") ? { surprise: [] } : { data: [] };
    if (url.pathname.endsWith("/collections")) body = { success: true, collections: [{ _id: "fixture-bundle" }] };
    if (url.pathname.endsWith("/storefront")) {
      visited.push(page);
      if (unavailable && page === 2) {
        res.writeHead(503).end();
        return;
      }
      body = {
        success: true, total: 3, pages: 2,
        data: page === 1 ? [item("a", "camera-one"), { ...item("b", "hidden"), isActive: false }]
          : [item("c", "camera&two")],
      };
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const run = async (site = "", extra = {}) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./generate-sitemap.mjs", import.meta.url))], {
      env: {
        ...process.env, SITE_URL: site, SITEMAP_STRICT: "1", SITEMAP_OUT_DIR: dir,
        SITEMAP_API_URL: `http://127.0.0.1:${server.address().port}/api`,
        ...extra,
      },
      stdio: "ignore",
    });
    return (await once(child, "exit"))[0];
  };
  try {
    assert.equal(await run(), 0);
    assert.deepEqual(visited, [1, 2]);
    const xml = await readFile(join(dir, "sitemap.xml"), "utf8");
    assert.match(xml, /https:\/\/www\.belgmla\.com\/product\/camera-one/);
    assert.match(xml, /https:\/\/www\.belgmla\.com\/product\/camera%26two/);
    assert.match(xml, /https:\/\/www\.belgmla\.com\/collections\/fixture-bundle/);
    assert.doesNotMatch(xml, /hidden|vercel\.app/);
    assert.match(await readFile(join(dir, "robots.txt"), "utf8"), /Sitemap: https:\/\/www\.belgmla\.com\/sitemap\.xml/);
    assert.equal(await run("https://example.invalid"), 1);
    assert.equal(await run("https://www.belgmla.com/other"), 1);
    assert.deepEqual(visited, [1, 2]);
    assert.equal(await run("", {
      VERCEL_ENV: "preview", BELGMLA_DEPLOYMENT_ENV: "staging",
      BELGMLA_STAGING_API_ORIGIN: "https://blgomla-api.vercel.app",
      SITEMAP_API_URL: "https://blgomla-api.vercel.app/api",
    }), 1);
    invalidTree = true;
    assert.equal(await run(), 1);
    assert.equal(await readFile(join(dir, "sitemap.xml"), "utf8"), xml);
    invalidTree = false;
    unavailable = true;
    assert.equal(await run(), 1);
    assert.equal(await readFile(join(dir, "sitemap.xml"), "utf8"), xml);
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
