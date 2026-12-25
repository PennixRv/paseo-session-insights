import assert from "node:assert/strict";
import { test } from "node:test";
import { accountRpc } from "../shared/account.ts";
import { createAccountReader } from "../server/sub2api.ts";

const start = Date.parse("2026-12-25T08:00:00Z");
const config = { baseUrl: "https://sub2api.invalid", accountId: 1, token: "fixture-only-key" };
function source() {
  let now = start;
  let denied = false;
  let partial = false;
  let zero = false;
  let accountId = 1;
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push(url);
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("x-api-key"), config.token);
    if (denied) return new Response(null, { status: 403 });
    let data;
    if (url.pathname.endsWith("/quota")) data = {
      fetched_at: Math.floor(now / 1000), plan_type: "pro",
      rate_limit: { primary_window: { limit_window_seconds: 18000, used_percent: 20, reset_at: now / 1000 + 3600 },
        secondary_window: { limit_window_seconds: 604800, used_percent: 42, reset_at: now / 1000 + 86400 } },
      rate_limit_reset_credits: { available_count: 0, credits: [] },
    };
    else if (url.pathname.endsWith("/stats")) data = {
      summary: { total_tokens: zero ? 0 : 220, total_requests: zero ? 0 : 2 },
      history: [{ date: "2026-12-25" }],
      models: partial || zero ? [] : [{ requests: 2, total_tokens: 220, input_tokens: 100,
        output_tokens: 20, cache_creation_tokens: 10, cache_read_tokens: 90 }],
    };
    else data = { id: accountId, platform: "openai", type: "oauth",
      credentials: { plan_type: "pro", subscription_expires_at: "2026-12-31T00:00:00Z" } };
    return Response.json({ code: 0, data });
  };
  return {
    fetcher, calls, clock: () => now,
    advance() { now += 60_001; }, deny() { denied = true; },
    partial() { partial = true; }, zero() { zero = true; }, wrongAccount() { accountId = 2; },
  };
}

test("Sub2API uses one fixed account and all three Shanghai periods without exporting the key", async () => {
  const upstream = source();
  const reader = createAccountReader(async () => config, upstream.fetcher, upstream.clock);
  const signal = new AbortController().signal;
  const status = await reader(signal, true);
  assert.equal(status.state, "available");
  assert.equal(upstream.calls.length, 0);
  const [first, same] = await Promise.all([reader(signal), reader(signal)]);
  assert.deepEqual(first, same);
  const value = accountRpc.output.parse(first);
  assert(value.state === "enabled");
  assert.equal(value.plan, "Pro 200");
  assert.deepEqual(value.today.data, { tokens: 220, requests: 2, cache: 45 });
  assert.deepEqual(value.week.data, value.today.data);
  assert.deepEqual(value.month?.data, value.today.data);
  assert.deepEqual(value.quota.data?.window, { used: 42, resetAt: start / 1000 + 86400 });
  assert.deepEqual(value.quota.data?.cards, { count: 0, earliest: null, incomplete: false });
  assert.deepEqual(upstream.calls.filter(url => url.pathname.endsWith("/stats"))
    .map(url => url.searchParams.get("days")), ["1", "7", "30"]);
  assert.equal(upstream.calls.length, 5);
  assert(!JSON.stringify(value).includes(config.token));
});

test("Sub2API partial model detail does not fabricate a zero cache hit rate", async () => {
  const upstream = source();
  upstream.partial();
  const reader = createAccountReader(async () => config, upstream.fetcher, upstream.clock);
  const result = await reader(new AbortController().signal);
  assert(result.state === "enabled");
  assert.deepEqual(result.month?.data, { tokens: 220, requests: 2, cache: null });
  upstream.advance();
  upstream.zero();
  const zero = await reader(new AbortController().signal);
  assert(zero.state === "enabled");
  assert.deepEqual(zero.today.data, { tokens: 0, requests: 0, cache: null });
});

test("Sub2API revocation and wrong account clear the protected readings", async () => {
  for (const wrong of [false, true]) {
    const upstream = source();
    const reader = createAccountReader(async () => config, upstream.fetcher, upstream.clock);
    const signal = new AbortController().signal;
    assert.equal((await reader(signal)).state, "enabled");
    upstream.advance();
    if (wrong) upstream.wrongAccount(); else upstream.deny();
    const result = await reader(signal);
    assert.equal(result.state, "forbidden");
    assert(!JSON.stringify(result).includes("tokens"));
  }
});

test("Sub2API missing or replaced grants cannot inherit the old binding", async () => {
  let input: typeof config | "missing-key" = "missing-key";
  const upstream = source();
  const reader = createAccountReader(async () => input, upstream.fetcher, upstream.clock);
  const signal = new AbortController().signal;
  assert.deepEqual(await reader(signal), { state: "missing-key" });
  input = config;
  const first = await reader(signal, true);
  input = { ...config, token: "different-fixture-key" };
  const changed = await reader(signal, true);
  assert("binding" in first && "binding" in changed);
  assert.notEqual(first.binding, changed.binding);
  assert.equal(upstream.calls.length, 0);
});

test("Sub2API slow quota does not block statistics and later publishes the quota", async () => {
  const upstream = source();
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  let completed!: () => void;
  const quotaDone = new Promise<void>(resolve => { completed = resolve; });
  const reader = createAccountReader(async () => config, async (input, init) => {
    if (String(input).endsWith("/quota")) {
      await waiting;
      const response = await upstream.fetcher(input, init);
      completed();
      return response;
    }
    return upstream.fetcher(input, init);
  }, upstream.clock);
  const signal = AbortSignal.timeout(1000);
  const first = await reader(signal);
  assert(first.state === "enabled");
  assert.equal(first.today.state, "ready");
  assert.equal(first.quota.data, undefined);
  release();
  await quotaDone;
  const final = await reader(signal);
  assert(final.state === "enabled");
  assert.equal(final.quota.state, "ready");
  assert.equal(final.quota.data?.window?.used, 42);
});
