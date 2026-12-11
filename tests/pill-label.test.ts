import assert from "node:assert/strict";
import test from "node:test";
import { pillLabel } from "../client/pill-label.ts";
import { emptySnapshot } from "../shared/metrics.ts";

test("the mobile pill shows only latency and speed in order with accessible labels", () => {
  const snapshot = emptySnapshot("waiting");
  snapshot.metrics.ttft = { state: "ready", value: 4000 };
  snapshot.metrics.tps = { state: "ready", value: 37.7 };
  assert.deepEqual(pillLabel(snapshot), {
    label: "4s/37.7tps",
    title: "会话指标，首 token 耗时 4s，流式输出速率 37.7 tok/s",
  });
  snapshot.metrics.ttft = { state: "stale", value: 4000 };
  assert.equal(pillLabel(snapshot).label, "37.7tps");
});

test("missing values are omitted while zero remains a valid reading", () => {
  const snapshot = emptySnapshot("waiting");
  assert.equal(pillLabel(snapshot).label, "指标");
  snapshot.metrics.ttft = { state: "ready", value: 0 };
  assert.equal(pillLabel(snapshot).label, "0ms");
});
