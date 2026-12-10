import assert from "node:assert/strict";
import test from "node:test";
import { makeWebsiteConsultant } from "../utils/websiteConsultant.js";
import { answer } from "../utils/supportBrain.js";

function invoke(handler, body) {
  const res = { code: 200, set() {}, status(code) { this.code = code; return this; },
    json(data) { this.data = data; return this; } };
  return handler({ body, user: { _id: "synthetic-customer" } }, res).then(() => res);
}

test("website consultant validates input and keeps private account routes local", async () => {
  const handler = makeWebsiteConsultant({ available: () => true, answer: () => assert.fail("unexpected provider call") });
  assert.equal((await invoke(handler, { message: "x".repeat(801) })).code, 400);
  assert.equal((await invoke(handler, { message: "camera", history: [{ role: "system", content: "fixture" }] })).code, 400);
  assert.equal((await invoke(handler, { message: "fixture@example.test" })).code, 400);
  assert.equal((await invoke(handler, { message: "عايز أتابع طلبي", lang: "ar" })).data.suggestions[0].to, "/account");
  assert.equal((await invoke(handler, { message: "speak to someone" })).data.suggestions[0].to, "/contact");
  assert.equal((await invoke(makeWebsiteConsultant({ available: () => false }), {})).code, 503);
});

test("website provider request omits account tools and filters private history", async t => {
  const envPrev = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test-intercepted-provider";
  t.after(() => {
    if (envPrev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = envPrev;
  });
  let round = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    const payload = JSON.parse(opts.body);
    assert.deepEqual(payload.tools.map(tool => tool.name), ["search_products", "shipping_facts", "public_product_details", "technical_references"]);
    assert(!JSON.stringify(payload).includes("fixture@example.test"));
    if (round++ === 0) {
      return Response.json({ content: [{ type: "tool_use", id: "tool_example", name: "public_product_details", input: { sku: "" } }] });
    }
    assert.deepEqual(JSON.parse(payload.messages.at(-1).content[0].content), { found: false });
    return Response.json({ content: [{ type: "text", text: "Which model are you comparing?" }] });
  });
  const handler = makeWebsiteConsultant({ available: () => true });
  const response = await invoke(handler, { message: "Compare two cameras", history: [
    { role: "user", content: "fixture@example.test" }, { role: "assistant", content: "Which device?" },
  ] });
  assert.equal(round, 2);
  assert.equal(response.data.source, "model");
});

test("a failed model call leaves the website route unavailable", async () => {
  const handler = makeWebsiteConsultant({ available: () => true, answer: async () => ({ source: "rules", text: "Fallback" }) });
  assert.equal((await invoke(handler, { message: "How do I configure a camera?" })).code, 503);
});

test("social model availability stays disabled by default even with configured credentials", async t => {
  const previous = process.env.ANTHROPIC_API_KEY;
  const flag = process.env.SUPPORT_SOCIAL_MODEL_ENABLED;
  process.env.ANTHROPIC_API_KEY = "mocked-provider-credential";
  delete process.env.SUPPORT_SOCIAL_MODEL_ENABLED;
  t.after(() => {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
    if (flag === undefined) delete process.env.SUPPORT_SOCIAL_MODEL_ENABLED;
    else process.env.SUPPORT_SOCIAL_MODEL_ENABLED = flag;
  });
  const outbound = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const result = await answer({ text: "Can an NVR work without PoE?", channel: "whatsapp", modelOnly: true });
  assert.equal(result, null);
  assert.equal(outbound.mock.callCount(), 0);
});
