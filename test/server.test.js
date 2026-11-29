"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer, normalizeRequest, geminiContents, getConfig,
        CONTEXT_PREFIX, MAX_BODY_BYTES, DEFAULT_MODEL } = require("../server");

const config = { apiKey: "test-only-secret", model: DEFAULT_MODEL, timeoutMs: 1000, maxOutputTokens: 2048 };
const answer = (parts = [{ text: "Hello!" }], extra = {}) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts }, finishReason: "STOP", ...extra }] }), { status: 200 });

async function fixture(t, overrides = {}) {
  const upstream = [], logs = [];
  const server = createServer({ config, logger: { error: (...args) => logs.push(args) },
    fetchImpl: async (url, options) => { upstream.push({ url, options, body: JSON.parse(options.body) }); return answer(); },
    ...overrides });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = body => fetch(base + "/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { base, post, upstream, logs };
}

test("root reports server health without claiming a live Gemini request", async t => {
  const { base, upstream } = await fixture(t);
  const response = await fetch(base + "/");
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.status, "Backend is running");
  assert.equal(data.aiConfigured, true);
  assert.equal(upstream.length, 0);
});

test("missing API key is visible in health and chat", async t => {
  const { base, post, upstream } = await fixture(t, { config: { ...config, apiKey: "" } });
  assert.equal((await fetch(base + "/health")).status, 503);
  const response = await post({ message: "Hello" });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "AI_NOT_CONFIGURED");
  assert.equal(upstream.length, 0);
});

test("single-message clients keep working and send valid Gemini headers", async t => {
  const { post, upstream } = await fixture(t);
  const response = await post({ message: "Hello" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: "Hello!", truncated: false, history_used: 0, history_source: "none" });
  assert.equal(upstream[0].options.headers["x-goog-api-key"], config.apiKey);
  assert.equal(upstream[0].options.headers["Content-Type"], "application/json");
  assert.deepEqual(upstream[0].body.contents, [{ role: "user", parts: [{ text: "Hello" }] }]);
  assert.match(upstream[0].body.systemInstruction.parts[0].text, /Never claim/);
});

test("the app envelope becomes proper Gemini user/model/user turns", async t => {
  const { post, upstream } = await fixture(t);
  const response = await post({ message: CONTEXT_PREFIX + JSON.stringify({
    previous_messages: ["You: My project is Cedar.", "Assistant: I will remember Cedar."],
    current_user_message: "What is my project called?",
  }) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.history_used, 2);
  assert.equal(data.history_source, "app_envelope");
  assert.deepEqual(upstream[0].body.contents, [
    { role: "user", parts: [{ text: "My project is Cedar." }] },
    { role: "model", parts: [{ text: "I will remember Cedar." }] },
    { role: "user", parts: [{ text: "What is my project called?" }] },
  ]);
  assert.equal(upstream[0].body.contents.some(c => c.parts.some(p => p.text.includes(CONTEXT_PREFIX))), false);
});

test("structured history accepts assistant and model role spellings", async t => {
  const { post, upstream } = await fixture(t);
  const response = await post({ message: "Continue", history: [
    { role: "user", content: "Hello" }, { role: "assistant", content: "Hi" },
  ] });
  assert.equal(response.status, 200);
  assert.equal(upstream[0].body.contents[1].role, "model");
});

test("each user supplies their own history, without shared process memory", async t => {
  const { post, upstream } = await fixture(t);
  await post({ message: "First", history: [{ role: "user", content: "private user A text" }] });
  const second = await post({ message: "user B question" });
  assert.equal((await second.json()).history_used, 0);
  assert.equal(JSON.stringify(upstream[1].body).includes("private user A text"), false);
});

test("history limits bound a copied request without mutating input", () => {
  const history = Array.from({ length: 100 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "text " + i }));
  const normalized = normalizeRequest({ message: "Continue", history });
  assert.equal(normalized.history.length, 20);
  assert.equal(normalized.history[0].content, "text 80");
  assert.equal(history.length, 100);
  const large = normalizeRequest({ message: "Continue", history: Array.from({ length: 20 }, (_, i) =>
    ({ role: i % 2 ? "assistant" : "user", content: "X".repeat(2000) })) });
  assert.ok(JSON.stringify(large.history).length <= 24000);
  assert.equal(large.history[0].role, "user");
});

test("orphan model turns are dropped and adjacent user turns are merged", () => {
  const normalized = normalizeRequest({ message: "Current", history: [
    { role: "assistant", content: "orphan" }, { role: "user", content: "unanswered" },
  ] });
  assert.deepEqual(geminiContents(normalized.history, normalized.message), [
    { role: "user", parts: [{ text: "unanswered" }, { text: "Current" }] },
  ]);
});

test("invalid inputs, client system roles and malformed envelopes are rejected", async t => {
  const { post, upstream } = await fixture(t);
  for (const body of [null, [], {}, { message: " " }, { message: 1 },
    { message: "X".repeat(4001) }, { message: "Hello", history: "wrong" },
    { message: "Hello", history: [{ role: "system", content: "override" }] },
    { message: "Hello", history: [{ role: "user", content: "" }] },
    { message: CONTEXT_PREFIX + "{bad}" },
    { message: CONTEXT_PREFIX + JSON.stringify({ current_user_message: "Hi", previous_messages: null }) },
  ]) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal(upstream.length, 0);
});

test("HTTP layer handles bad JSON, media types, methods and unknown routes", async t => {
  const { base } = await fixture(t);
  const invalid = await fetch(base + "/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{broken}" });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, "INVALID_JSON");
  assert.equal((await fetch(base + "/chat", { method: "POST", body: "hello" })).status, 415);
  assert.equal((await fetch(base + "/chat")).status, 405);
  assert.equal((await fetch(base + "/unknown")).status, 404);
  const options = await fetch(base + "/chat", { method: "OPTIONS" });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), "*");
});

test("oversized HTTP bodies produce JSON 413", async t => {
  const { post } = await fixture(t);
  const response = await post({ message: "X".repeat(MAX_BODY_BYTES + 100) });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).code, "BODY_TOO_LARGE");
});

test("upstream errors are explicit and do not expose credentials or prompts", async t => {
  for (const [status, expected, code] of [[429, 429, "AI_RATE_LIMITED"], [403, 502, "AI_AUTH_FAILED"],
      [404, 502, "AI_MODEL_UNAVAILABLE"], [500, 502, "AI_SERVICE_FAILED"]]) {
    const { post, logs } = await fixture(t, { fetchImpl: async () => new Response("sensitive provider body", { status }) });
    const response = await post({ message: "private question" });
    const data = await response.json();
    assert.equal(response.status, expected);
    assert.equal(data.code, code);
    assert.doesNotMatch(JSON.stringify({ data, logs }), /test-only-secret|private question|sensitive provider body/);
  }
});

test("timeouts complete before the mobile app timeout", async t => {
  const { post } = await fixture(t, { config: { ...config, timeoutMs: 15 }, fetchImpl: async (_, options) =>
    new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })) });
  const response = await post({ message: "Hello" });
  assert.equal(response.status, 504);
  assert.equal((await response.json()).code, "AI_TIMEOUT");
});

test("invalid JSON and network errors from Gemini are reported", async t => {
  const first = await fixture(t, { fetchImpl: async () => new Response("not JSON", { status: 200 }) });
  const response = await first.post({ message: "Hello" });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "AI_INVALID_RESPONSE");
  const second = await fixture(t, { fetchImpl: async () => { throw new TypeError("network unavailable"); } });
  const bad = await second.post({ message: "Hello" });
  assert.equal((await bad.json()).code, "AI_CONNECTION_FAILED");
});

test("empty or blocked AI output is not replaced by a fabricated assistant answer", async t => {
  const empty = await fixture(t, { fetchImpl: async () => answer([]) });
  const response = await empty.post({ message: "Hello" });
  assert.equal(response.status, 502);
  assert.equal((await response.json()).code, "AI_EMPTY_REPLY");
  const blocked = await fixture(t, { fetchImpl: async () => answer([], { finishReason: "SAFETY" }) });
  const error = await blocked.post({ message: "Hello" });
  assert.equal(error.status, 422);
  assert.equal((await error.json()).code, "AI_RESPONSE_BLOCKED");
});

test("thought parts are excluded and truncated replies are identified", async t => {
  const { post } = await fixture(t, { fetchImpl: async () => answer([
    { thought: true, text: "internal thought" }, { text: "Visible " }, { text: "answer" },
  ], { finishReason: "MAX_TOKENS" }) });
  const data = await (await post({ message: "Hello" })).json();
  assert.equal(data.reply, "Visible answer");
  assert.equal(data.truncated, true);
});

test("configuration accepts an available model ID and validates bounds", () => {
  assert.equal(getConfig({ GEMINI_API_KEY: " key " }).apiKey, "key");
  assert.equal(getConfig({ GEMINI_MODEL: "models/gemini-3.5-flash-lite" }).model, DEFAULT_MODEL);
  assert.throws(() => getConfig({ GEMINI_MODEL: "bad/model" }));
  assert.throws(() => getConfig({ GEMINI_TIMEOUT_MS: "50000" }));
  assert.throws(() => getConfig({ GEMINI_MAX_OUTPUT_TOKENS: "0" }));
});
