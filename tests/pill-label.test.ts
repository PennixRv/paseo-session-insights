import assert from "node:assert/strict";
import test from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import { pillLabel, pillReadingText } from "../client/pill-label.ts";
import { quotaIcon, quotaSegments, quotaTimePercent, quotaTone } from "../client/quota-display.ts";
import { collaborationIcons, innerPaths, statusRing, svg } from "../client/status-glyphs.ts";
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
    assert.equal(pillReadingText(label), `${ttft}·${tps.replace(" tok/s", "tok/s")}`);
  }
  assert.match(pillLabel({ ttft: { state: "ready", value: 1200100 }, tps: { state: "ready", value: 99900 } }).title,
    /1200\.1s，流式输出速率 99900 tok\/s$/);
  assert.equal(pillReadingText({}), "");
  assert.equal(pillReadingText({ tps: "0 tok/s" }, 0), "0%·0tok/s");
  assert.equal(pillReadingText({ ttft: "3.4s", tps: "37.3 tok/s" }, 42), "42%·3.4s·37.3tok/s");
  assert.equal(pillReadingText({}, 42.37), "42.37%");
});

test("quota icon distinguishes unavailable, empty, partial and full", () => {
  for (const [percent, circles] of [[undefined, 1], [0, 1], [42.37, 2], [100, 2]] as const) {
    const icon = quotaIcon(percent);
    assert.equal(findSvgIconProblem(icon.svg), null);
    assert.match(icon.svg, /viewBox="0 0 24 24".*stroke-width="2.8"/);
    assert.equal(icon.svg.match(/<circle /g)?.length, circles);
    assert.equal(icon.svg.includes('stroke-dasharray="2 2"'), percent === undefined);
    assert.equal(icon.svg.includes('transform="rotate'), percent === 42.37);
  }
});

test("quota colors change only at the accepted thresholds and stale quota is neutral", () => {
  assert.deepEqual([undefined, 0, 74.99, 75, 89.99, 90, 100].map(value => quotaTone(value, true)),
    ["foregroundMuted", "statusSuccess", "statusSuccess", "statusWarning", "statusWarning", "statusDanger", "statusDanger"]);
  assert.equal(quotaTone(94, false), "foregroundMuted");
});

test("the seven equal quota segments fill from left to right without rounding the active segment", () => {
  assert.deepEqual(quotaSegments(0), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(quotaSegments(100 / 7), [100, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(quotaSegments(32), [100, 100, 24, 0, 0, 0, 0]);
  assert.deepEqual(quotaSegments(75), [100, 100, 100, 100, 100, 25, 0]);
  assert.deepEqual(quotaSegments(100), [100, 100, 100, 100, 100, 100, 100]);
});

test("elapsed quota time uses seven fixed 24-hour segments and clamps at both ends", () => {
  const hour = 3_600_000;
  const start = Date.parse("2026-11-01T07:00:00Z");
  const reset = start + 7 * 24 * hour;
  const progress = (now: number) => quotaTimePercent(reset / 1000, now);
  assert.equal(progress(start - 1), 0);
  assert.equal(progress(start), 0);
  assert.equal(progress(start + 84 * hour), 50);
  assert.deepEqual(quotaSegments(progress(start + 24 * hour)), [100, 0, 0, 0, 0, 0, 0]);
  assert(progress(reset - 1) < 100);
  assert.equal(progress(reset), 100);
  assert.equal(progress(reset + 1), 100);
  assert.equal(quotaTimePercent((reset + 7 * 24 * hour) / 1000, reset), 0);
});

test("Paseo accepts capsule glyphs with the signal layer independent from its ring", () => {
  for (const icon of [...Object.values(collaborationIcons), svg(statusRing),
    ...Object.values(innerPaths).map(path => svg(`<path d="${path}"/>`))]) {
    assert.equal(findSvgIconProblem(icon.svg), null);
  }
  assert.notEqual(collaborationIcons.delegation.svg, collaborationIcons.teamwork.svg);
  assert(Object.values(innerPaths).every(path => !svg(`<path d="${path}"/>`).svg.includes("<circle")));
});

test("missing values are omitted while zero remains a valid reading", () => {
  const snapshot = emptySnapshot("waiting");
  const iconOnly = { title: "会话指标" };
  assert.deepEqual(pillLabel(), iconOnly);
  assert.deepEqual(pillLabel(snapshot.metrics), iconOnly);
  snapshot.metrics.ttft = { state: "ready", value: 0 };
  assert.equal(pillLabel(snapshot.metrics).ttft, "0ms");
});
