import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountCache } from "../client/account-state.ts";
import type { AccountSnapshot } from "../shared/account.ts";

const account = {
  state: "enabled",
  quota: { state: "ready", data: { window: { used: 42, resetAt: 900 }, cards: null } },
  subscription: { state: "ready", data: null },
  today: { state: "ready", data: { tokens: 620000, cost: 0.25, requests: 6, cache: 50 } },
  week: { state: "error" },
} satisfies AccountSnapshot;

test("account switches prefer the target cache and keep unknown-target placeholders out of trusted data", async () => {
  let now = 100;
  let selected = "a".repeat(64);
  const cache = createAccountCache(() => now);
  const responses = new Map<string, AccountSnapshot>([
    [selected, { ...account, binding: selected }],
    ["b".repeat(64), { ...account, binding: "b".repeat(64),
      today: { state: "ready", data: { ...account.today.data, tokens: 111 } } }],
    ["c".repeat(64), { ...account, binding: "c".repeat(64),
      quota: { state: "error" }, today: { state: "error" } }],
  ]);
  const view = cache.attach(async only => only ? { state: "available", binding: selected } : responses.get(selected)!);
  await view.refresh(false);
  selected = "b".repeat(64);
  now += 60_000;
  await view.refresh(false);
  selected = "a".repeat(64);
  now += 60_000;
  await view.probe();
  let value = view.snapshot();
  assert(value?.state === "enabled");
  assert.equal(value.today.data?.tokens, 620000);
  selected = "c".repeat(64);
  now += 60_000;
  await view.probe();
  value = view.snapshot();
  assert(value?.state === "enabled");
  assert.equal(value.today.data?.tokens, 620000);
  assert.equal(value.today.state, "stale");
  assert.equal(view.quota(), undefined);
  await view.refresh(false);
  value = view.snapshot();
  assert(value?.state === "enabled");
  assert.equal(value.today.data?.tokens, 620000);
  const other = cache.attach(async () => ({ state: "available", binding: selected }));
  await other.probe();
  const shared = other.snapshot();
  assert(shared?.state === "enabled");
  assert.equal(shared.today.data, undefined, "the placeholder is not the new account's data");
  assert.equal(shared.quota.data, undefined);
  other.dispose();
  view.dispose();
});

test("a remounted footer immediately restores the same daemon's account view and avoids a duplicate read", async () => {
  let now = 100;
  let calls = 0;
  const cache = createAccountCache(() => now);
  const view = cache.attach(async only => only ? { state: "available" } : ++calls === 1 ? account : { state: "forbidden" });
  const otherDaemon = cache.attach(async () => account);
  await view.refresh(false);
  view.showAccount = true;
  now += 45_000;
  assert.equal(view.snapshot(), account);
  assert.equal(view.showAccount, true);
  assert.equal(view.refreshDelay(), 15_000);
  assert.equal(await view.refresh(true), account);
  assert.equal(await view.refresh(false), account);
  assert.equal(calls, 1);
  assert.equal(otherDaemon.snapshot(), undefined);
  assert.equal(otherDaemon.showAccount, false);
  now += 15_000;
  assert.equal(view.snapshot()?.state, "enabled");
  assert.deepEqual(await view.refresh(false), { state: "forbidden" });
  assert.deepEqual(view.snapshot(), { state: "forbidden" });
  view.dispose();
  assert.equal(view.snapshot(), undefined);
});

test("a cold refresh waits for a pending status check then publishes the full snapshot", async () => {
  let finish!: (value: AccountSnapshot) => void;
  const status = new Promise<AccountSnapshot>(resolve => { finish = resolve; });
  const view = createAccountCache(() => 100).attach(async only => only ? status : account);
  const previous = view.probe();
  const full = view.refresh(false);
  finish({ state: "available" });
  await previous;
  await full;
  assert.equal(view.snapshot(), account);
});

test("a partial refresh retains same-account values beyond several retries", async () => {
  let now = 100;
  const binding = "a".repeat(64);
  const partial = { ...account, binding, today: { state: "rate-limited" } } satisfies AccountSnapshot;
  let next: AccountSnapshot = { ...account, binding };
  const view = createAccountCache(() => now).attach(async only => only ? { state: "available", binding } : next);
  await view.refresh(false);
  now += 60_000;
  next = partial;
  const retained = await view.refresh(false);
  assert(retained?.state === "enabled");
  assert.deepEqual(retained.today, { state: "stale", data: account.today.data });
  assert.equal(retained.quota, partial.quota);
  now += 240_000;
  const repeated = await view.refresh(false);
  assert(repeated?.state === "enabled");
  assert.deepEqual(repeated.today, retained.today);
  assert.equal(repeated.quota.data?.window?.used, 42);
  view.dispose();
});

test("a missing monthly cache rate does not hide its last value or freeze current counters", async () => {
  const start = Date.parse("2026-12-19T15:56:00Z");
  const binding = "a".repeat(64);
  let now = start;
  let tokens = 95, requests = 41, rate: number | null = 97.35;
  let currentBinding = binding;
  const view = createAccountCache(() => now).attach(async statusOnly => statusOnly
    ? { state: "available", binding: currentBinding }
    : { ...account, observedAt: now, binding: currentBinding,
        month: { state: "ready", data: { tokens, requests, cache: rate } } });
  await view.refresh(false);

  rate = null;
  for (let i = 0; i < 2; i++) {
    now += 60_000;
    tokens += 5;
    requests++;
    const snapshot = await view.refresh(false);
    assert(snapshot?.state === "enabled");
    assert.deepEqual(snapshot.month?.data, { tokens, requests, cache: 97.35 });
    assert.deepEqual(snapshot.retainedCache, { month: true });
  }
  now += 60_000;
  rate = 0;
  let snapshot = await view.refresh(false);
  assert(snapshot?.state === "enabled");
  assert.equal(snapshot.month?.data?.cache, 0);
  assert.equal(snapshot.retainedCache, undefined);

  now += 60_000;
  rate = null;
  snapshot = await view.refresh(false);
  assert(snapshot?.state === "enabled");
  assert.equal(snapshot.month?.data?.cache, null, "the Shanghai rolling window changed");
  now += 60_000;
  rate = 98;
  await view.refresh(false);
  now += 60_000;
  currentBinding = "b".repeat(64);
  rate = null;
  snapshot = await view.refresh(false);
  assert(snapshot?.state === "enabled");
  assert.equal(snapshot.month?.data?.cache, null, "the old account must not supply a rate");
  view.dispose();
});

test("the first frame on another verified daemon shows the same account during refresh", async () => {
  let now = 100;
  const cache = createAccountCache(() => now);
  const binding = "a".repeat(64);
  const source = { ...account, binding };
  let reads = 0;
  const first = cache.attach(async only => only ? { state: "available", binding } : (++reads, source));
  let finish!: (value: AccountSnapshot) => void;
  const pending = new Promise<AccountSnapshot>(resolve => { finish = resolve; });
  const second = cache.attach(async statusOnly => statusOnly ? { state: "available", binding } : pending);
  const unrelated = cache.attach(async () => ({ state: "available", binding: "b".repeat(64) }));
  const unknown = cache.attach(async () => ({ state: "available" }));
  await Promise.all([second.probe(), unrelated.probe(), unknown.probe()]);
  await first.refresh(false);
  first.showAccount = true;
  assert.equal(second.snapshot(), source);
  assert.equal(second.showAccount, true);
  assert.equal(unrelated.snapshot()?.state, "available");
  assert.equal(unknown.snapshot()?.state, "available");

  now += 60_000;
  const refresh = second.refresh(false);
  assert.equal(second.snapshot()?.state, "enabled");
  finish({ state: "forbidden", binding });
  await refresh;
  assert.equal(first.snapshot()?.state, "forbidden");
  assert.equal(second.snapshot()?.state, "forbidden");
  assert.equal((await first.refresh(false))?.state, "forbidden");
  assert.equal(reads, 1);
});

test("a verified reconnect retains old display at a reset or previous day without granting current quota", async () => {
  const start = Date.parse("2026-12-12T15:59:30Z");
  let now = start;
  const binding = "a".repeat(64);
  const source: AccountSnapshot = { ...account, binding, observedAt: start, quota: {
    state: "ready", data: { window: { used: 42, resetAt: start / 1000 + 40 }, cards: null },
  }, subscription: { state: "ready", data: "2026-12-31" } };
  const cache = createAccountCache(() => now);
  const initial = cache.attach(async only => only ? { state: "available", binding } : source);
  await initial.refresh(false);
  assert.equal(initial.expiryDelay(), 30_000);
  initial.dispose();
  let reads = 0;
  const reconnect = cache.attach(async only => only ? { state: "available", binding } : (++reads, { state: "error" }));
  assert.equal(reconnect.snapshot(), undefined);
  await reconnect.probe();
  assert.equal(reconnect.snapshot(), source);
  await reconnect.refresh(false);
  assert.equal(reads, 0);

  now += 60_000;
  const refresh = reconnect.refresh(false);
  assert.equal(reconnect.snapshot()?.state, "enabled");
  await refresh;
  const stale = reconnect.snapshot();
  assert(stale?.state === "enabled");
  assert.equal(reconnect.snapshot(), stale);
  assert.equal(stale.subscription.state, "stale");
  assert.equal(stale.quota.data?.window?.used, 42);
  assert.deepEqual(stale.today, { state: "stale", data: account.today.data });
  assert.equal(reads, 1);
  now += 300_000;
  const stillVisible = reconnect.snapshot();
  assert(stillVisible?.state === "enabled");
  assert.equal(stillVisible.subscription.data, "2026-12-31");
  assert.equal(reconnect.quota(), undefined);
});

test("Shanghai midnight and quota reset trigger a due source read without waiting for the minute throttle", async () => {
  for (const boundary of ["midnight", "quota"] as const) {
    let now = Date.parse(boundary === "midnight" ? "2026-12-30T15:59:50Z" : "2026-12-30T12:00:00Z");
    const binding = "d".repeat(64);
    let calls = 0;
    const reset = now + (boundary === "quota" ? 10_000 : 3600_000);
    const view = createAccountCache(() => now).attach(async only => only ? { state: "available", binding } : ({
      ...account, binding, observedAt: now, quota: { state: "ready", data: {
        cards: null, window: { used: ++calls, resetAt: (calls === 1 ? reset : now + 3600_000) / 1000 },
      } },
    }));
    await view.refresh(false);
    assert.equal(calls, 1);
    now += 10_000;
    assert.equal(view.refreshDelay(), 0);
    await view.refresh(false);
    assert.equal(calls, 2);
    assert.ok(view.refreshDelay() > 0);
    view.dispose();
  }
});

test("the capsule and overview keep the same verified quota window until reset or authorization loss", async () => {
  let now = 0;
  const cache = createAccountCache(() => now);
  const binding = "a".repeat(64);
  const source = { ...account, binding };
  const first = cache.attach(async only => only ? { state: "available", binding } : source);
  await first.refresh(false);
  first.dispose();
  now = 130_000;
  let resolve!: (value: AccountSnapshot) => void;
  const deferred = new Promise<AccountSnapshot>(done => { resolve = done; });
  const reopened = cache.attach(async only => only ? { state: "available", binding } : deferred);
  assert.equal(reopened.quota(), undefined);
  await reopened.probe();
  const pending = reopened.refresh(false);
  const before = reopened.snapshot();
  assert(before?.state === "enabled");
  assert.equal(before.quota.data?.window?.used, 42);
  assert.equal(reopened.quota()?.used, 42);
  resolve({ state: "forbidden", binding });
  await pending;
  assert.equal(reopened.quota(), undefined);
  reopened.dispose();

  now = 0;
  const renewed = cache.attach(async () => source);
  await renewed.probe();
  assert.equal(renewed.quota()?.used, 42);
  now = 900_000;
  assert.equal(renewed.quota(), undefined);
  renewed.dispose();
});

test("a missing quota window preserves the same current cycle and fresh card count", async () => {
  let now = 0;
  const binding = "a".repeat(64);
  let response: AccountSnapshot = { ...account, binding };
  const view = createAccountCache(() => now).attach(async only =>
    only ? { state: "available", binding } : response);
  await view.refresh(false);
  now = 60_001;
  response = { ...account, binding, quota: { state: "error",
    data: { window: null, cards: { count: 0, earliest: null, incomplete: false } } } };
  await view.refresh(false);
  const previous = view.snapshot();
  assert(previous?.state === "enabled");
  assert.equal(previous.quota.state, "stale");
  assert.equal(previous.quota.data?.cards?.count, 0);
  assert.equal(view.quota()?.used, 42);
  now = 900_000;
  assert.equal(view.quota(), undefined);
  view.dispose();
});
test("credentials lost on revalidation cannot reuse an old snapshot on reconnect", async () => {
  let now = 100;
  const cache = createAccountCache(() => now);
  const binding = "a".repeat(64);
  let revoked = false;
  const source: AccountSnapshot = { ...account, binding };
  const view = cache.attach(async statusOnly => revoked ? { state: "missing-key" } :
    statusOnly ? { state: "available", binding } : source);
  await view.refresh(false);
  now += 60_000;
  revoked = true;
  await view.refresh(false);
  assert.equal(view.snapshot()?.state, "missing-key");
  view.dispose();
  const reconnect = cache.attach(async () => ({ state: "available", binding }));
  await reconnect.probe();
  assert.equal(reconnect.snapshot()?.state, "available");
});

test("one daemon's failed probe does not suppress another daemon's account refresh", async () => {
  let now = 100;
  const cache = createAccountCache(() => now);
  const binding = "a".repeat(64);
  const source = { ...account, binding };
  let reads = 0;
  const online = cache.attach(async only => only ? { state: "available", binding } : (++reads, source));
  const offline = cache.attach(async () => now === 100 ? { state: "available", binding } : { state: "error" });
  await online.refresh(false);
  await offline.probe();
  now += 60_000;
  await offline.refresh(false);
  const stale = offline.snapshot();
  assert(stale?.state === "enabled" && stale.quota.state === "stale");
  assert.equal(online.snapshot()?.state, "enabled");
  await online.refresh(false);
  assert.equal(reads, 2);
  assert.equal(online.snapshot(), source);
  assert.equal(offline.expiryDelay(), 60_000);
});

test("one source changing its configured binding does not leave a concurrent view stuck on the old read", async () => {
  let now = 100;
  const cache = createAccountCache(() => now);
  const original = "a".repeat(64);
  const replacement = "b".repeat(64);
  const source = { ...account, binding: original };
  let swapped = false;
  let complete!: (value: AccountSnapshot) => void;
  let reads = 0;
  const waiting = new Promise<AccountSnapshot>(resolve => { complete = resolve; });
  const a = cache.attach(async status => status ? { state: "available", binding: original } : swapped ? waiting : source);
  const b = cache.attach(async status => status ? { state: "available", binding: original } : (++reads, source));
  await a.refresh(false);
  await b.probe();
  now += 60_000;
  swapped = true;
  const aRead = a.refresh(false);
  const bRead = b.refresh(false);
  complete({ ...source, binding: replacement, plan: "Plus" });
  await Promise.all([aRead, bRead]);
  assert(a.snapshot()?.state === "enabled" && b.snapshot() === source);
  assert.equal(reads, 1);
});

test("rebinding retains only a marked display and unload discards it", async () => {
  let now = 100;
  const cache = createAccountCache(() => now);
  const source = { ...account, binding: "a".repeat(64) };
  const first = cache.attach(async () => source);
  let binding = source.binding;
  const second = cache.attach(async () => ({ state: "available", binding }));
  await first.refresh(false);
  await second.probe();
  first.dispose();
  assert.equal(second.snapshot(), source);
  now += 60_000;
  binding = "b".repeat(64);
  await second.probe();
  const display = second.snapshot();
  assert(display?.state === "enabled");
  assert.equal(display.today.data?.tokens, source.today.data.tokens);
  assert.equal(display.today.state, "stale");
  assert.equal(second.quota(), undefined);
  second.dispose();
  assert.equal(second.snapshot(), undefined);
});
