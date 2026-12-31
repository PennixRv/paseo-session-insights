import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createCopilotReader } from "../server/copilot.ts";
import { copilotRpc, currentCopilotReading } from "../shared/copilot.ts";

const from = Date.UTC(2026, 11, 1);
const reset = Date.UTC(2027, 0, 1);
const now = Date.UTC(2026, 11, 18);
const config = { baseUrl: "https://viewer.invalid:9999", token: "synthetic-viewer" };
function subscription(overrides: object = {}) {
  return { provider: "github-copilot", windows: [
    { id: "copilot:chat", used: 0, limit: 1 },
    { id: "copilot:premium_interactions", used: 10_542, limit: 40_000, usedPercent: 26.355,
      resetDate: "2027-01-01", ...overrides },
  ] };
}
function row(id: number, origin = "copilot", tokens = 3) {
  return { id, source: origin, created_at_ms: now - 10, input_tokens: tokens,
    output_tokens: tokens + 2, cache_read_input_tokens: tokens, cache_creation_input_tokens: 1,
    api_key_name: "never exposed by RPC" };
}
const events = (items: unknown[], extra: object = {}) => ({
  items, page: 1, page_size: 100, period: "this_month", total: items.length, total_pages: 1,
  range: { start_ms: from, end_ms: now + 1 }, ...extra,
});
const response = (value: unknown, isolation = "false", status = 200) =>
  Response.json(value, { headers: { "X-API-Key-Usage-Isolated": isolation }, status });

test("a single shared refresh returns quota and verified Copilot-only aggregates", async () => {
  const calls: string[] = [];
  let time = now;
  let releaseScan!: () => void;
  const scan = new Promise<void>(resolve => { releaseScan = resolve; });
  const read = createCopilotReader(new AbortController().signal, async () => config, async (url, options) => {
    const path = new URL(String(url));
    calls.push(path.pathname);
    assert.equal(path.origin, config.baseUrl);
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("authorization"), `Bearer ${config.token}`);
    if (path.pathname === "/usage/github-copilot") return response(subscription());
    assert.equal(path.search, "?period=this_month&page=1&page_size=100");
    await scan;
    return response(events([row(3), row(2, "provider", 900), row(1, "copilot", 5)]));
  }, () => time);
  let settled = false;
  const first = read().then(result => { settled = true; return result; });
  const second = read();
  await setImmediate();
  assert.equal(settled, false, "the first response must wait for its own due scan");
  releaseScan();
  const [left, right] = await Promise.all([first, second]);
  assert.deepEqual(left, right);
  assert.deepEqual(left.state === "enabled" && left.quota, { used: 10_542, limit: 40_000,
    percent: 26.355, unlimited: false, resetAt: reset });
  const result = copilotRpc.output.parse(left);
  assert.deepEqual(result.state === "enabled" && result.usage, { input: 18, output: 12, requests: 2, cache: 8 / 18 * 100 });
  assert.ok(!JSON.stringify(result).includes("never exposed"));
  assert.deepEqual(calls, ["/usage/github-copilot", "/token-usage/events", "/token-usage/events"]);
  time += 61_000;
  await read();
  assert.equal(calls.length, 4, "a quota refresh does not rescan the active cycle");
  assert.deepEqual(currentCopilotReading(result, reset), { state: "enabled" });
});

test("usage preserves real zeros, treats a zero cache denominator as unavailable and never manufactures exact quota", async () => {
  const read = createCopilotReader(new AbortController().signal, async () => config, async url =>
    new URL(String(url)).pathname === "/usage/github-copilot"
      ? response(subscription({ used: undefined, unlimited: true })) : response(events([])), () => now);
  const result = await read();
  assert.equal(result.state, "enabled");
  if (result.state !== "enabled") return;
  assert.equal(result.quota?.unlimited, true);
  assert.equal(result.quota?.used, undefined);
  assert.equal(result.quota?.limit, undefined);
  assert.equal(result.quota?.percent, undefined);
  assert.deepEqual(result.usage, { input: 0, output: 0, requests: 0, cache: null });
});

test("partial Copilot quota retains fields only for the same bounded window and viewer", async () => {
  let time = now;
  let data = subscription();
  let token = config.token;
  const read = createCopilotReader(new AbortController().signal, async () => ({ ...config, token }), async url =>
    response(new URL(String(url)).pathname === "/usage/github-copilot" ? data : events([])), () => time);
  await read();
  data = subscription({ used: undefined, limit: undefined, usedPercent: undefined });
  time += 60_000;
  const retained = await read();
  assert(retained.state === "enabled");
  assert.equal(retained.quota?.percent, 26.355);
  assert.equal(retained.quotaStale, true);

  token = "another-synthetic-viewer";
  time += 60_000;
  const rebound = await read();
  assert(rebound.state === "enabled");
  assert.equal(rebound.quota?.percent, undefined);
  assert.equal(rebound.quotaStale, false);

  data = subscription();
  time += 60_000;
  await read();
  data = subscription({ resetDate: "2027-02-01", usedPercent: undefined });
  time = reset;
  const rolled = await read();
  assert(rolled.state === "enabled");
  assert.equal(rolled.quota?.percent, undefined);
});

test("walks the full page sequence, verifies the first page and does not carry totals into another cycle", async () => {
  let time = now;
  const pages: number[] = [];
  const read = createCopilotReader(new AbortController().signal, async () => config, async url => {
    const route = new URL(String(url));
    if (route.pathname === "/usage/github-copilot") return response(subscription(time < reset ? {} : {
      used: 1, usedPercent: 0.0025, resetDate: "2027-02-01",
    }));
    const page = Number(route.searchParams.get("page"));
    pages.push(page);
    if (time >= reset) return response(events([], { range: { start_ms: reset, end_ms: reset + 1 } }));
    const items = page === 1 ? Array.from({ length: 100 }, (_, index) => row(103 - index)) : [row(3, "other"), row(2), row(1)];
    return response(events(items, { page, total: 103, total_pages: 2 }));
  }, () => time);
  const december = await read();
  assert.equal(december.state === "enabled" && december.usage?.requests, 102);
  assert.deepEqual(pages, [1, 2, 1]);
  time = reset;
  const january = await read();
  assert.equal(january.state === "enabled" && january.quota?.used, 1);
  assert.deepEqual(january.state === "enabled" && january.usage, { input: 0, output: 0, requests: 0, cache: null });
  assert.deepEqual(pages, [1, 2, 1, 1, 1]);
});

test("a full cycle exceeding 25 pages is read rather than silently discarded", async () => {
  const pages: number[] = [];
  const read = createCopilotReader(new AbortController().signal, async () => config, async url => {
    const path = new URL(String(url));
    if (path.pathname === "/usage/github-copilot") return response(subscription());
    const page = Number(path.searchParams.get("page"));
    pages.push(page);
    const length = Math.min(100, 2750 - (page - 1) * 100);
    const items = Array.from({ length }, (_, index) => {
      const id = 2750 - (page - 1) * 100 - index;
      return row(id, id === 1 ? "other" : "copilot");
    });
    return response(events(items, { page, total: 2750, total_pages: 28 }));
  }, () => now);
  const result = await read();
  assert(result.state === "enabled");
  assert.deepEqual(result.usage, { input: 2749 * 7, output: 2749 * 5, requests: 2749, cache: 3 / 7 * 100 });
  assert.deepEqual(pages, [...Array.from({ length: 28 }, (_, index) => index + 1), 1]);
});

test("unconfigured, isolated, non-monthly, shifted, drifting and duplicate histories cannot appear as full cycle usage", async () => {
  const disabled = createCopilotReader(new AbortController().signal, async () => undefined,
    async () => { assert.fail("unconfigured reader made a request"); }, () => now);
  assert.deepEqual(await disabled(), { state: "disabled" });
  for (const mode of ["isolated", "non-monthly", "shifted", "drift", "duplicate"] as const) {
    let eventReads = 0;
    const reader = createCopilotReader(new AbortController().signal, async () => config, async url => {
      if (new URL(String(url)).pathname === "/usage/github-copilot") {
        return response(subscription(mode === "non-monthly" ? { resetDate: "2027-01-02" } : {}),
          mode === "isolated" ? "true" : "false");
      }
      eventReads++;
      if (mode === "shifted") return response(events([], { range: { start_ms: from + 5, end_ms: now } }));
      if (mode === "drift") return response(events([row(eventReads)]));
      return response(events([row(1), row(1)]));
    }, () => now);
    const result = await reader();
    assert.equal(result.state, "enabled");
    assert.equal(result.state === "enabled" && result.usage, undefined, mode);
    assert.equal(eventReads, mode === "isolated" || mode === "non-monthly" ? 0 : mode === "drift" ? 2 : 1, mode);
  }
});

test("network loss marks same-cycle readings stale; explicit authorization loss clears them", async () => {
  let time = now;
  let code = 200;
  const active = new AbortController();
  const read = createCopilotReader(active.signal, async () => config, async url =>
    new URL(String(url)).pathname === "/usage/github-copilot"
      ? response(subscription(), "false", code) : response(events([row(1)])), () => time);
  await read();
  code = 503;
  time += 60_000;
  const stale = await read();
  assert.ok(stale.state === "enabled" && stale.quotaStale && stale.usageStale);
  code = 403;
  time += 60_000;
  assert.deepEqual(await read(), { state: "enabled" });
  active.abort();
  assert.deepEqual(await read(), { state: "disabled" });
});
