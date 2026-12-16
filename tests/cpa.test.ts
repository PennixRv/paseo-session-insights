import assert from "node:assert/strict";
import { test } from "node:test";
import { accountRpc } from "../shared/account.ts";
import { createAccountReader } from "../server/cpa.ts";

const binding = "a".repeat(64);
const now = Date.parse("2026-12-11T15:59:50Z");
const fixture = {
  binding, snapshot: {
    day: "2026-12-11", observedAt: now, plan: "plus",
    quota: { used: 12.5, resetAt: (now + 120_000) / 1000 },
    cards: { count: 0, incomplete: false },
    subscription: "2026-12-31T00:00:00Z",
    today: { tokens: 40, requests: 2, lastSeen: now - 1000, cache: 75 },
  },
};

test("an omitted window is not a confirmed zero and does not hide sourced card count", async () => {
  const read = createAccountReader(async () => JSON.stringify({
    ...fixture, snapshot: { ...fixture.snapshot, quota: undefined },
  }), () => now);
  const result = await read(new AbortController().signal);
  assert(result.state === "enabled");
  assert.deepEqual(result.quota, { state: "error", data: { window: null,
    cards: { count: 0, earliest: null, incomplete: false } } });
});
test("shares simultaneous account reads without starting SSH for a status probe", async () => {
  const calls: boolean[] = [];
  const read = createAccountReader(async status => {
    calls.push(status);
    return JSON.stringify(status ? { binding } : fixture);
  }, () => now);
  const signal = new AbortController().signal;
  assert.deepEqual(await read(signal, true), { binding, state: "available" });
  const [a, b] = await Promise.all([read(signal), read(signal)]);
  assert.deepEqual(a, b);
  assert.deepEqual(calls, [true, false]);
  const data = accountRpc.output.parse(a);
  assert(data.state === "enabled");
  assert.equal(data.plan, "Plus");
  assert.deepEqual(data.today.data, { tokens: 40, requests: 2, cache: 75 });
  assert.deepEqual(data.quota.data?.cards, { count: 0, incomplete: false, earliest: null });
  assert.equal(data.week.data, undefined);
  assert.equal(data.week.state, "error");
  assert.equal(data.month?.state, "error");
  assert.equal(data.quota.data?.window?.used, 12.5);
});

test("new CPA projection preserves a zero-count month and explicit revocation", async () => {
  const signal = new AbortController().signal;
  let payload: unknown = { binding, snapshot: { ...fixture.snapshot, month: { tokens: 0, requests: 0, lastSeen: null } } };
  const read = createAccountReader(async () => JSON.stringify(payload), () => now);
  const reading = await read(signal);
  assert(reading.state === "enabled");
  assert.deepEqual(reading.month?.data, { tokens: 0, requests: 0, cache: null });
  payload = { binding, snapshot: { state: "forbidden" } };
  assert.deepEqual(await read(signal), { binding, state: "forbidden" });
});

test("CPA can omit all unverified usage windows without discarding verified quota", async () => {
  const { today, ...withoutUsage } = fixture.snapshot;
  const read = createAccountReader(async () => JSON.stringify({ binding, snapshot: withoutUsage }), () => now);
  const value = accountRpc.output.parse(await read(new AbortController().signal));
  assert(value.state === "enabled");
  assert.equal(value.quota.data?.window?.used, 12.5);
  assert.deepEqual([value.today, value.week, value.month], [
    { state: "error", data: undefined }, { state: "error", data: undefined }, { state: "error", data: undefined },
  ]);
});

test("clears previous day and rejects expired, invalid or unauthorized account data", async () => {
  let time = now;
  let payload = JSON.stringify(fixture);
  const reader = createAccountReader(async () => payload, () => time);
  const signal = new AbortController().signal;
  time += 15_000;
  const nextDay = await reader(signal);
  assert(nextDay.state === "enabled" && nextDay.today.state === "stale" && !nextDay.today.data);
  time += 60_000;
  assert.deepEqual(await reader(signal), { state: "error" });
  time = now;
  payload = JSON.stringify({ ...fixture, snapshot: { ...fixture.snapshot, accessToken: "unexpected" } });
  assert.deepEqual(await reader(signal), { state: "error" });
  payload = JSON.stringify({ state: "missing-key" });
  assert.deepEqual(await reader(signal), { state: "missing-key" });
});
