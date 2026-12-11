import assert from "node:assert/strict";
import test from "node:test";
import { pillLabel } from "../client/pill-label.ts";
import type { AccountSnapshot } from "../shared/account.ts";
import { emptySnapshot } from "../shared/metrics.ts";

const account: AccountSnapshot = {
  state: "enabled",
  quota: { state: "ready", data: { window: { used: 14, resetAt: 0 }, cards: null } },
  subscription: { state: "ready", data: null },
  today: { state: "error" }, week: { state: "error" },
};

test("the mobile pill reads quota, latency and speed in a stable order with accessible labels", () => {
  const snapshot = emptySnapshot("waiting");
  snapshot.metrics.ttft = { state: "ready", value: 4000 };
  snapshot.metrics.tps = { state: "ready", value: 37.7 };
  assert.deepEqual(pillLabel(account, snapshot), {
    label: "14%/4s/37.7tps",
    title: "会话指标，七日额度已用 14%，首 token 耗时 4s，流式输出速率 37.7 tok/s",
  });
  snapshot.metrics.ttft = { state: "stale", value: 4000 };
  assert.equal(pillLabel(account, snapshot).label, "14%/37.7tps");
});

test("missing values are omitted while zero remains a valid reading", () => {
  const snapshot = emptySnapshot("waiting");
  assert.equal(pillLabel(undefined, snapshot).label, "指标");
  const noQuota = { ...account, quota: { ...account.quota, state: "stale" as const } };
  snapshot.metrics.ttft = { state: "ready", value: 0 };
  assert.equal(pillLabel(noQuota, snapshot).label, "0ms");
});
