import assert from "node:assert/strict";
import test from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { pillLabel, quotaIcon } from "../client/pill-label.ts";
import { emptySnapshot } from "../shared/metrics.ts";

test("the mobile pill shows only latency and speed in order with accessible labels", () => {
  const snapshot = emptySnapshot("waiting");
  snapshot.metrics.ttft = { state: "ready", value: 4000 };
  snapshot.metrics.tps = { state: "ready", value: 37.7 };
  assert.deepEqual(pillLabel(snapshot.metrics), {
    ttft: "4s",
    tps: "37.7tps",
    title: "会话指标，首 token 耗时 4s，流式输出速率 37.7 tok/s",
  });
  snapshot.metrics.ttft = { state: "stale", value: 4000 };
  assert.equal(pillLabel(snapshot.metrics).tps, "37.7tps");
  assert.equal(pillLabel(snapshot.metrics).ttft, undefined);
});

test("quota icon distinguishes unavailable, empty, partial and full", () => {
  for (const [percent, circles] of [[undefined, 1], [0, 1], [42.37, 2], [100, 2]] as const) {
    const icon = quotaIcon(percent);
    assert.equal(findSvgIconProblem(icon.svg), null);
    assert.match(icon.svg, /viewBox="0 0 16 16"/);
    assert.equal(icon.svg.match(/<circle /g)?.length, circles);
    assert.equal(icon.svg.includes('stroke-dasharray="2 2"'), percent === undefined);
    assert.equal(icon.svg.includes('transform="rotate'), percent === 42.37);
  }
});

test("missing values are omitted while zero remains a valid reading", () => {
  const snapshot = emptySnapshot("waiting");
  const iconOnly = { title: "会话指标" };
  assert.deepEqual(pillLabel(), iconOnly);
  assert.deepEqual(pillLabel(snapshot.metrics), iconOnly);
  snapshot.metrics.ttft = { state: "ready", value: 0 };
  assert.equal(pillLabel(snapshot.metrics).ttft, "0ms");
});
