import assert from "node:assert/strict";
import test from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { pillLabel, pillReadingText, quotaIcon } from "../client/pill-label.ts";
import { emptySnapshot } from "../shared/metrics.ts";

test("the mobile pill shows only latency and speed in order with accessible labels", () => {
  const snapshot = emptySnapshot("waiting");
  snapshot.metrics.ttft = { state: "ready", value: 4000 };
  snapshot.metrics.tps = { state: "ready", value: 37.7 };
  assert.deepEqual(pillLabel(snapshot.metrics), {
    ttft: "4s",
    tps: "37.7 tok/s",
    title: "会话指标，首 token 耗时 4s，流式输出速率 37.7 tok/s",
  });
  snapshot.metrics.ttft = { state: "stale", value: 4000 };
  assert.equal(pillLabel(snapshot.metrics).tps, "37.7 tok/s");
  assert.equal(pillLabel(snapshot.metrics).ttft, "4s");
  assert.match(pillLabel(snapshot.metrics).title, /4s（上次读数）/);
});

test("one compact reading group retains the usual precision and abbreviates exceptional values", () => {
  for (const [ms, rate, ttft, tps] of [
    [6700, 7.94, "6.7s", "7.94 tok/s"],
    [12800, 103.4, "12.8s", "103 tok/s"],
    [999, 0.0999, "999ms", "0.1 tok/s"],
    [999.8, 0.005, "1s", "<.01 tok/s"],
    [998900, 999.9, "999s", "1k tok/s"],
    [1200100, 99900, "≥1ks", "≥1k tok/s"],
  ] as const) {
    const label = pillLabel({ ttft: { state: "ready", value: ms }, tps: { state: "ready", value: rate } });
    assert.deepEqual([label.ttft, label.tps], [ttft, tps]);
    assert.equal(pillReadingText(label), `${ttft}\u2009|\u2009${tps}`);
  }
  assert.match(pillLabel({ ttft: { state: "ready", value: 1200100 }, tps: { state: "ready", value: 99900 } }).title,
    /1200\.1s，流式输出速率 99900 tok\/s$/);
  assert.equal(pillReadingText({}, true), "指标");
  assert.equal(pillReadingText({ tps: "0 tok/s" }, true), "0 tok/s");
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
