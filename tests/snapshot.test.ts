import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFocusedSessionId, findFocusedAgent, sameTarget, sessionBindingKey, type SessionBinding } from "../client/focus.ts";
import { createSession, createSessionDisplay, retainSessionDisplay } from "../client/session.ts";
import { pillLabel, pillReadingText } from "../client/pill-label.ts";
import { fixtureSnapshot } from "../server/fixture.ts";
import { createSnapshotHandler, type Subject } from "../server/snapshot.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import { detailGroups, emptySnapshot, metricIds, sessionMetricIds, sessionSnapshot, sessionSnapshotSchema, snapshotSchema, targetSchema } from "../shared/metrics.ts";

test("a display surface survives composer remounts without sharing trusted values or other panes", () => {
  const display = createSessionDisplay();
  const otherPane = createSessionDisplay();
  const first = createSession(async () => fixtureSnapshot(1));
  const second = createSession(async () => fixtureSnapshot(2));
  const ready = sessionSnapshot(fixtureSnapshot(1));
  ready.metrics.input = { state: "ready", value: 444 };
  const loading = sessionSnapshot(emptySnapshot("loading"));
  display(first, ready);
  const remounted = display(second, loading);
  assert.equal(remounted.metrics.input.state, "stale");
  assert.equal("value" in remounted.metrics.input && remounted.metrics.input.value, 444);
  assert.equal(second.current().metrics.input.state, "loading");
  assert.equal(otherPane(second, loading).metrics.input.state, "loading");
  const next = sessionSnapshot(fixtureSnapshot(2));
  next.metrics.input = { state: "ready", value: 222 };
  assert.equal(display(second, next).metrics.input, next.metrics.input);
  assert.equal(display(undefined, loading).metrics.input.state, "stale");
  const denied = sessionSnapshot(emptySnapshot("forbidden"));
  assert.equal(display(second, denied).metrics.input.state, "forbidden");
  assert.equal(display(second, loading).metrics.input.state, "loading");
  first.dispose();
  second.dispose();
});

test("workspace names follow exact session history, gaps and renames without granting transition authority", async () => {
  const a = createSession(async () => ({ ...fixtureSnapshot(1), activeTaskDirectory: "task-a" }), Date.now, "name-host-a");
  const b = createSession(async () => ({ ...fixtureSnapshot(2), activeTaskDirectory: "task-b" }), Date.now, "name-host-b");
  const display = createSessionDisplay();
  try {
    await a.refresh();
    a.setWorkspaceTitle("工作区 A");
    await b.refresh();
    b.setWorkspaceTitle("工作区 B");
    assert.equal(display(a, a.current(), "工作区 A").workspaceTitle, "工作区 A");
    assert.equal(display(undefined, sessionSnapshot(emptySnapshot("loading"))).workspaceTitle, "工作区 A");
    assert.equal(display(b, b.current()).workspaceTitle, "工作区 B");
    assert.equal(display(a, a.current()).workspaceTitle, "工作区 A");
    assert.equal(display(a, a.current(), "工作区 A 改名").workspaceTitle, "工作区 A 改名");
    a.setWorkspaceTitle("工作区 A 改名");
    a.dispose();
    const restored = createSession(async () => emptySnapshot("error"), Date.now, "name-host-a");
    assert.equal(restored.current().workspaceTitle, "工作区 A 改名");
    assert.equal(restored.current().workspaceTitleStale, true);
    const newTarget = createSession(async () => emptySnapshot("error"), Date.now, "name-host-c");
    assert.equal(display(newTarget, newTarget.current()).workspaceTitle, "工作区 A 改名");
    assert.equal(newTarget.current().workspaceTitle, undefined);
    newTarget.dispose(true);
    assert.equal(display(undefined, sessionSnapshot(emptySnapshot("loading"))).workspaceTitle, undefined);
    restored.dispose(true);
  } finally { a.dispose(true); b.dispose(true); }
});

test("confirmed revocation clears names and tasks from both target history and the display frame", async () => {
  let reading: ReturnType<typeof fixtureSnapshot> = { ...fixtureSnapshot(1), activeTaskDirectory: "private-task" };
  const session = createSession(async () => reading, Date.now, "revoked-metadata");
  const display = createSessionDisplay();
  try {
    await session.refresh();
    session.setWorkspaceTitle("private-workspace");
    display(session, session.current(), "private-workspace");
    reading = emptySnapshot("forbidden");
    await session.refresh();
    const denied = display(session, session.current());
    assert.equal(denied.activeTaskDirectory, null);
    assert.equal(denied.workspaceTitle, null);
    assert.equal(display(undefined, sessionSnapshot(emptySnapshot("loading"))).workspaceTitle, undefined);
    const reopened = createSession(async () => emptySnapshot("error"), Date.now, "revoked-metadata");
    assert.equal(reopened.current().workspaceTitle, undefined);
    assert.equal(reopened.current().activeTaskDirectory, undefined);
    reopened.dispose(true);
  } finally { session.dispose(true); }
});

test("session metrics v2 have no Teamwork fields; old readers retain their original fields", async () => {
  const target = { workspaceId: "workspace", agentId: "agent" };
  const resolve = async () => ({ ...target, serverId: "host", threadId: "thread", workspaceRoot: "/project" });
  const requests: boolean[] = [];
  const handler = createSnapshotHandler(async (_subject, includeTeamwork) => {
    requests.push(includeTeamwork);
    return fixtureSnapshot(100);
  });
  const [legacy, current] = await Promise.all([
    handler.read(target, resolve), handler.read(target, resolve, resolve, false).then(sessionSnapshot),
  ]);
  assert.deepEqual(requests, [true, false]);
  assert.deepEqual(Object.keys(snapshotSchema.parse(legacy).metrics), [...metricIds]);
  assert.deepEqual(Object.keys(sessionSnapshotSchema.parse(current).metrics), [...sessionMetricIds]);
  const mismatch = await handler.read(target, resolve, resolve, false, "previous-thread");
  assert.equal(mismatch.metrics.input.state, "unlinked");
  assert.deepEqual(requests, [true, false]);
});

test("a cold-target display withdraws only transition fields whose original source was revoked", async () => {
  for (const removed of [false, true]) {
    let reading: ReturnType<typeof fixtureSnapshot> = { ...fixtureSnapshot(1), activeTaskDirectory: "private-task-a" };
    const a = createSession(async () => reading);
    const b = createSession(async () => emptySnapshot("error"));
    const display = createSessionDisplay();
    try {
      await a.refresh();
      a.setWorkspaceTitle("private-title-a");
      display(a, a.current());
      assert.equal(display(b, b.current()).activeTaskDirectory, "private-task-a");
      if (removed) a.dispose(true);
      else { reading = emptySnapshot("forbidden"); await a.refresh(); }
      await b.refresh();
      const withdrawn = display(b, b.current(), "工作区 B");
      assert.equal(withdrawn.activeTaskDirectory, undefined);
      assert.equal(withdrawn.workspaceTitle, "工作区 B");
      assert.equal("value" in withdrawn.metrics.input, false);
      assert.equal(b.current().activeTaskDirectory, undefined);
      assert.equal(display(b, b.current(), "工作区 B").workspaceTitle, "工作区 B");
    } finally { a.dispose(true); b.dispose(true); }
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("switching the visible session preserves a marked frame without modifying the target's reading", () => {
  const prior = sessionSnapshot(fixtureSnapshot(100));
  const loading = sessionSnapshot(emptySnapshot("loading"));
  const display = retainSessionDisplay(loading, prior);
  assert.deepEqual(display.metrics.input, { ...prior.metrics.input, state: "stale" });
  assert.equal(loading.metrics.input.state, "loading");
  const target = sessionSnapshot(fixtureSnapshot(200));
  target.metrics.input = { state: "ready", value: 333 };
  assert.deepEqual(retainSessionDisplay(target, prior).metrics.input, { state: "ready", value: 333 });
  const unlinked = sessionSnapshot(emptySnapshot("unlinked"));
  assert.equal(retainSessionDisplay(unlinked, prior).metrics.input.state, "unlinked");
});

test("session and collaboration cache bindings include the current physical source root", () => {
  const binding = { serverId: "server", agentId: "agent", workspaceId: "workspace", runtimeId: "thread", root: "/first" };
  assert.notEqual(sessionBindingKey(binding), sessionBindingKey({ ...binding, root: "/second" }));
  assert.notEqual(sessionBindingKey(binding), sessionBindingKey({ ...binding, serverId: "other" }));
  assert.equal(sessionBindingKey(binding), sessionBindingKey({ ...binding }));
});

test("one metric can retain the last value while independent readings keep updating", async () => {
  let now = 1_000;
  const initial = fixtureSnapshot(now);
  const next = fixtureSnapshot(now);
  next.metrics.cost = { state: "error" };
  let response = initial;
  const session = createSession(async () => sessionSnapshot(response), () => now);
  await session.refresh();
  response = next;
  for (now of [8_000, 31_001, 300_000]) {
    await session.refresh();
    assert.deepEqual(session.current().metrics.cost, { ...initial.metrics.cost, state: "stale" });
    assert.equal(session.current().metrics.input.state, "ready");
  }
  next.metrics.cost = { state: "forbidden" };
  next.activeTaskDirectory = null;
  await session.refresh();
  assert.deepEqual(session.current().metrics.cost, { state: "forbidden" });
  assert.equal(session.current().activeTaskDirectory, null);
  session.dispose();
});

test("same-thread source changes cannot make an old gateway amount trusted data for the new source", async () => {
  let response = sessionSnapshot(fixtureSnapshot(100));
  for (const id of ["cost", "ttft", "tps"] as const) response.metrics[id].sourceBinding = "source-a";
  const session = createSession(async () => response, Date.now, "gateway-source-switch");
  await session.refresh();
  const missing = sessionSnapshot(emptySnapshot("waiting"));
  for (const id of ["cost", "ttft", "tps"] as const) missing.metrics[id].sourceBinding = "source-b";
  response = missing;
  await session.refresh();
  assert.equal(session.current().metrics.cost.state, "stale");
  const other = createSession(async () => missing, Date.now, "gateway-source-switch");
  assert.equal(other.current().metrics.cost.state, "loading", "display-only source A was not cached as B data");
  response = sessionSnapshot(emptySnapshot("no-records"));
  for (const id of ["cost", "ttft", "tps"] as const) response.metrics[id].sourceBinding = "source-b";
  await session.refresh();
  assert.equal(session.current().metrics.cost.state, "no-records");
  session.dispose();
  other.dispose();
});

test("a linked session retains the last successful pair until the newest request has both measurements", async () => {
  const response = fixtureSnapshot(100);
  const measured = response.metrics.tps;
  const session = createSession(async () => sessionSnapshot(response), Date.now, "same-session-speed");
  await session.refresh();
  response.metrics.tps = { state: "no-records", sampleAt: 200 };
  response.metrics.ttft = { state: "ready", value: 4200, sampleAt: 200 };
  await session.refresh();
  assert.deepEqual(session.current().metrics.tps, { ...measured, state: "stale" });
  assert.deepEqual(session.current().metrics.ttft, { ...fixtureSnapshot(100).metrics.ttft, state: "stale" });
  response.metrics.ttft = { state: "ready", value: 4200, sampleAt: 300, requestId: "new-request" };
  response.metrics.tps = { state: "ready", value: 0, sampleAt: 300, requestId: "new-request" };
  await session.refresh();
  assert.deepEqual(session.current().metrics.tps, response.metrics.tps);
  session.invalidate("different-session-speed");
  response.metrics.tps = { state: "no-records" };
  await session.refresh();
  assert.equal(session.current().metrics.tps.state, "no-records");
  session.dispose(true);
});

test("both surfaces keep the same 16 metrics, units and groups", () => {
  const fixture = snapshotSchema.parse(fixtureSnapshot(100));
  assert.deepEqual(detailGroups.flatMap(group => [...group.ids]), [...metricIds]);
  assert.deepEqual(metricIds.map(id => formatMetric(id, fixture.metrics[id], true)),
    ["25.90M", "1.34M", "22.53M", "87%", "12", "$4.28", "1.2s", "46 tok/s", "3", "1", "12", "2", "2", "1", "0", "1"]);
  assert.equal(formatMetric("cost", { state: "partial", value: [{ amount: "2.34", currency: "CRED" }] }, true), "$2.34");
  assert.equal(formatMetric("input", fixture.metrics.input), "25.90M");
  assert.equal(formatMetric("cache", fixture.metrics.cache), "87.00%");
  assert.equal(formatMetric("cost", fixture.metrics.cost), "$4.28");
  assert.equal(formatMetric("tps", fixture.metrics.tps), "46 tok/s");
  assert.equal(sessionSnapshot(fixture).activeTaskTitle, "示例：整理项目任务");
  assert.equal(sessionSnapshot(fixture).activeTaskDirectory, "12-14-organize-project-tasks");
  assert.equal(sessionSnapshot({ ...fixture, activeTaskTitle: null }).activeTaskTitle, null);
  assert.equal(sessionSnapshot({ ...fixture, activeTaskDirectory: null }).activeTaskDirectory, null);
  assert.ok(!("activeTaskTitle" in sessionSnapshot(emptySnapshot("loading"))));
  assert.ok(!("activeTaskDirectory" in sessionSnapshot(emptySnapshot("loading"))));
});

test("account times use Shanghai dates across midnight and preserve date-only precision", () => {
  const time = Date.parse("2026-12-17T16:05:00Z");
  assert.equal(formatAccountTime("2026-12-17T16:05:00Z"), "12/18 00:05");
  assert.equal(formatAccountTime(time / 1000), "12/18 00:05");
  assert.equal(formatAccountTime("2026-12-18"), "12/18");
  assert.equal(formatAccountTime(null), "");
});

test("formatter distinguishes missing, tiny values and zero", () => {
  assert.equal(formatMetric("working", { state: "waiting" }, true), "");
  assert.equal(formatMetric("working", { state: "ready", value: 0 }, true), "0");
  assert.equal(formatMetric("cost", { state: "ready", value: [{ currency: "USD", amount: "0.00001" }] }, true), "<$0.01");
  assert.equal(formatMetric("cost", { state: "ready", value: [{ currency: "CRED", amount: "0.00001" }] }, true), "<$0.01");
  assert.equal(formatMetric("cost", { state: "ready", value: [{ currency: "CRED", amount: "0" }] }, true), "$0.00");
  const credits = emptySnapshot("waiting");
  credits.metrics.cost = { state: "partial", value: [{ currency: "CRED", amount: "0.5000000014" }] };
  assert.equal(snapshotSchema.safeParse(credits).success, true);
  assert.equal(formatMetric("cost", credits.metrics.cost, true), "$0.50");
  assert.equal(formatMetric("cost", credits.metrics.cost), "$0.5000000014");
  assert.equal(formatMetric("cost", { state: "ready", value: [{ currency: "CRED", amount: "123456" }] }, true), "$1.2e+5");
  assert.equal(formatMetric("cache", { state: "ready", value: 99.999 }, true), ">99.99%");
  assert.equal(formatMetric("input", { state: "ready", value: 50 }, true), "<0.01M");
  assert.equal(formatMetric("input", { state: "ready", value: 251_070_000 }, true), "251.07M");
  assert.equal(formatMetric("output", { state: "ready", value: 0 }, true), "0.00M");
  assert.equal(formatMetric("cachedInput", { state: "ready", value: 10_000_000_000 }, true), "10,000.00M");
  assert.equal(formatMetric("cost", { state: "partial", value: [{ currency: "USD", amount: "1.23" }, { currency: "EUR", amount: "2" }] }, true), "多币种");
  assert.equal(formatMetric("cost", { state: "partial", value: [{ currency: "USD", amount: "1.23" }, { currency: "EUR", amount: "2" }] }), "$1.23 · 2.00 EUR");
  assert.equal(targetSchema.safeParse({ workspaceId: "w", agentId: "a", threadId: "untrusted" }).success, false);
  const invalid = emptySnapshot("waiting");
  invalid.metrics.cache = { state: "ready", value: 103 };
  assert.equal(snapshotSchema.safeParse(invalid).success, false);
});

test("desktop requests share one fetch and reject old thread responses after invalidation", async () => {
  const first = deferred<ReturnType<typeof fixtureSnapshot>>();
  const second = deferred<ReturnType<typeof fixtureSnapshot>>();
  const pending = [first, second];
  let calls = 0;
  const session = createSession(() => pending[calls++].promise);
  const detach = session.attach();
  const a = session.refresh();
  const b = session.refresh();
  assert.equal(a, b);
  await Promise.resolve();
  session.invalidate();
  const next = session.refresh();
  first.resolve(fixtureSnapshot(1));
  await a;
  assert.equal(session.current().metrics.input.state, "loading");
  second.resolve(fixtureSnapshot(2));
  await next;
  assert.equal(session.current().metrics.input.observedAt, 2);
  assert.equal(calls, 2);
  detach();
  session.invalidate();
  await Promise.resolve();
  assert.equal(calls, 2);
  session.dispose();
});

test("visible sessions poll while running, settle once and pause when idle or hidden", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  const reads: number[] = [];
  const session = createSession(async () => {
    reads.push(Date.now());
    return fixtureSnapshot(Date.now());
  });
  const flush = async (elapsed = 0) => {
    mock.timers.tick(elapsed);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  session.setForeground(true);
  const detach = session.attach();
  await flush();
  await flush(30_000);
  assert.deepEqual(reads, [1_000]);

  session.setRunning(true);
  await flush();
  await flush(15_000);
  assert.deepEqual(reads, [1_000, 31_000, 46_000]);
  await flush(12_000);
  session.setRunning(false);
  await flush(4_999);
  assert.equal(reads.length, 3);
  await flush(1);
  assert.deepEqual(reads, [1_000, 31_000, 46_000, 63_000]);
  await flush(60_000);
  assert.equal(reads.length, 4);
  assert.equal(session.current().metrics.input.observedAt, 63_000);

  await session.refresh();
  assert.equal(reads.length, 5);
  session.setForeground(false);
  session.setRunning(true);
  await flush(30_000);
  assert.equal(reads.length, 5);
  session.setForeground(true);
  await flush();
  assert.equal(reads.length, 6);
  detach();
  await flush(30_000);
  assert.equal(reads.length, 6);
  session.dispose();
});

test("reattaching after a hidden turn schedules one final refresh even within throttling", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  let reads = 0;
  const session = createSession(async () => { reads++; return fixtureSnapshot(Date.now()); });
  session.setForeground(true);
  const detach = session.attach();
  await session.refresh();
  detach();
  mock.timers.tick(1_000);
  session.setRunning(true);
  mock.timers.tick(1_000);
  session.setRunning(false);
  const reattached = session.attach();
  assert.equal(reads, 1);
  mock.timers.tick(13_000);
  await Promise.resolve();
  assert.equal(reads, 2);
  reattached();
  session.dispose();
});

test("reactivating during an older read preserves one immediate follow-up intent", async () => {
  const first = deferred<ReturnType<typeof fixtureSnapshot>>();
  let calls = 0;
  const session = createSession(() => ++calls === 1 ? first.promise : Promise.resolve(fixtureSnapshot(2)));
  session.setForeground(true);
  const detach = session.attach();
  try {
    const pending = session.refresh();
    await Promise.resolve();
    session.setRunning(true);
    session.setRunning(false);
    first.resolve(fixtureSnapshot(1));
    await pending;
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(calls, 2);
    assert.equal(session.current().metrics.input.observedAt, 2);
  } finally {
    detach();
    session.dispose();
  }
});

test("manual refresh immediately starts one read even just after an automatic refresh", async () => {
  const response = deferred<ReturnType<typeof fixtureSnapshot>>();
  let reads = 0;
  const session = createSession(() => ++reads === 1 ? Promise.resolve(fixtureSnapshot(1)) : response.promise,
    () => 1_000);
  session.setForeground(true);
  const detach = session.attach();
  try {
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(session.current().metrics.input.observedAt, 1);
    const pending = session.refresh();
    assert.equal(session.status().reading, true);
    assert.equal(session.refresh(), pending);
    await Promise.resolve();
    assert.equal(reads, 2);
    response.resolve(fixtureSnapshot(2));
    await pending;
    assert.equal(session.current().metrics.input.observedAt, 2);
    assert.equal(session.status().reading, false);
  } finally {
    detach();
    session.dispose();
  }
});

test("the capsule reopens with the last performance sample while the same session refreshes", async () => {
  let now = 1;
  const initial = createSession(async () => fixtureSnapshot(1), () => now, "continuity-session");
  await initial.refresh();
  const sample = pillReadingText(pillLabel(initial.current().metrics));
  initial.dispose();

  now += 5 * 60_000;
  const delayed = deferred<ReturnType<typeof fixtureSnapshot>>();
  let response = delayed.promise;
  const reopened = createSession(() => response, () => now, "continuity-session");
  const label = () => pillReadingText(pillLabel(reopened.current().metrics));
  try {
    assert.equal(label(), sample);
    const pending = reopened.refresh();
    assert.equal(label(), sample);
    delayed.resolve(emptySnapshot("rate-limited"));
    await pending;
    assert.equal(label(), sample);
    assert.equal(reopened.current().metrics.ttft.state, "stale");
    assert.equal(reopened.current().activeTaskDirectory, initial.current().activeTaskDirectory);
    reopened.setConnected(false);
    assert.equal(label(), sample);
    await reopened.refresh();
    assert.equal(label(), sample);
    reopened.setConnected(true);
    response = Promise.resolve(fixtureSnapshot(2));
    await reopened.refresh();
    assert.equal(reopened.current().metrics.ttft.observedAt, 2);
    reopened.invalidate("different-session");
    assert.equal(label(), sample);
    assert.equal(reopened.current().activeTaskDirectoryStale, true);
    response = Promise.resolve(emptySnapshot("forbidden"));
    reopened.invalidate("continuity-session");
    assert.equal(label(), sample);
    await reopened.refresh();
    assert.equal(label(), "");
  } finally {
    reopened.dispose();
  }
});

test("an idle session publishes RPC failures and recovers with a fresh reading", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  let calls = 0;
  const session = createSession(async () => {
    if (++calls === 2) throw Error("Disconnected during foreground recovery");
    if (calls === 3) return sessionSnapshot(emptySnapshot("error"));
    return fixtureSnapshot(Date.now());
  });
  const tick = async (ms = 0) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  session.setForeground(true);
  const detach = session.attach();
  try {
    await tick();
    session.setForeground(false);
    await tick(5_000);
    session.setForeground(true);
    await tick();
    assert.equal(calls, 2);
    assert.equal(session.current().metrics.input.state, "stale");
    assert.equal(session.current().metrics.input.observedAt, 1_000);
    await tick(2_000);
    assert.equal(calls, 3);
    assert.equal(session.current().metrics.input.state, "stale");
    assert.equal(session.current().metrics.input.observedAt, 1_000);
    await tick(4_000);
    assert.equal(calls, 4);
    assert.equal(session.current().metrics.input.observedAt, 12_000);
    await tick(60_000);
    assert.equal(calls, 4);
  } finally {
    detach();
    session.dispose();
  }
});

test("transient failures and relinking retain display values; identity loss rejects values and copy eligibility", async () => {
  let response = fixtureSnapshot(1);
  const late = deferred<typeof response>();
  let readLate = false;
  const session = createSession(() => readLate ? late.promise : Promise.resolve(response));
  try {
    await session.refresh();
    assert.equal(session.current().metrics.input.state, "ready");
    for (const state of ["error", "rate-limited", "unlinked"] as const) {
      response = emptySnapshot(state);
      await session.refresh();
      if (state === "unlinked") assert.equal(session.current().metrics.input.state, "unlinked");
      else assert.equal(session.current().metrics.input.state, "stale");
      assert.equal(session.status().linked, state !== "unlinked");
      response = fixtureSnapshot(2);
      await session.refresh();
      assert.equal(session.current().metrics.input.observedAt, 2);
    }

    readLate = true;
    const previous = session.refresh();
    await Promise.resolve();
    session.invalidate();
    assert.equal(session.current().metrics.input.state, "stale");
    assert.equal(session.current().activeTaskDirectoryStale, true);
    readLate = false;
    response = emptySnapshot("unlinked");
    await session.refresh();
    session.invalidate();
    response = fixtureSnapshot(3);
    await session.refresh();
    late.resolve(fixtureSnapshot(1));
    await previous;
    assert.equal(session.current().metrics.input.observedAt, 3);
  } finally {
    session.dispose();
  }
});

test("binding switches prefer target history and never promote another target's display buffer into its cache", async () => {
  const reading = (value: number, requestId: string) => {
    const snapshot = fixtureSnapshot(value);
    snapshot.metrics.input = { state: "ready", value };
    snapshot.metrics.ttft = { state: "ready", value: value + 1, requestId };
    snapshot.metrics.tps = { state: "ready", value: value + 2, requestId };
    snapshot.activeTaskDirectory = requestId;
    return snapshot;
  };
  const b = createSession(async () => reading(222, "target-b"), Date.now, "switch-target-b");
  await b.refresh();
  b.dispose();
  let response = reading(111, "target-a");
  const session = createSession(async () => response, Date.now, "switch-target-a");
  const value = (id: "input" | "ttft" | "tps") => {
    const metric = session.current().metrics[id];
    assert.ok("value" in metric);
    return metric.value;
  };
  try {
    await session.refresh();
    session.invalidate("switch-target-b");
    assert.equal(value("input"), 222);
    assert.equal(session.current().metrics.input.state, "stale");
    assert.equal(session.current().activeTaskDirectory, "target-b");
    assert.equal(session.current().activeTaskDirectoryStale, true);
    response = emptySnapshot("error");
    await session.refresh();
    session.invalidate("switch-target-c");
    await session.refresh();
    assert.equal(value("input"), 222);
    const otherSurface = createSession(async () => response, Date.now, "switch-target-c");
    assert.equal(otherSurface.current().metrics.input.state, "loading");
    otherSurface.dispose();
    response = reading(333, "target-c");
    response.metrics.tps = { state: "loading" };
    await session.refresh();
    assert.equal(value("ttft"), 223);
    assert.equal(value("tps"), 224);
    response.metrics.tps = { state: "ready", value: 335, requestId: "target-c" };
    await session.refresh();
    assert.equal(value("ttft"), 334);
    assert.equal(value("tps"), 335);
    assert.equal(session.current().activeTaskDirectoryStale, undefined);
    session.invalidate("switch-target-a");
    assert.equal(value("input"), 111);
  } finally { session.dispose(true); }
});

test("idle recovery stops after three retries and reconnecting requests a new reading", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  let calls = 0;
  const session = createSession(async () => ++calls <= 4 ? emptySnapshot("error") : fixtureSnapshot(Date.now()));
  const tick = async (ms = 0) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  session.setForeground(true);
  const detach = session.attach();
  try {
    await tick();
    for (const delay of [2_000, 4_000, 8_000, 60_000]) await tick(delay);
    assert.equal(calls, 4);
    session.setConnected(false);
    session.setForeground(false);
    session.setForeground(true);
    await tick(20_000);
    assert.equal(calls, 4);
    session.setConnected(true);
    await tick();
    assert.equal(calls, 5);
    assert.equal(session.current().metrics.input.state, "ready");
  } finally {
    detach();
    session.dispose();
  }
});

test("partial billing keeps its coverage but does not extend polling for an idle session", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000 });
  let reads = 0;
  const session = createSession(async () => {
    reads++;
    const snapshot = fixtureSnapshot(Date.now());
    snapshot.metrics.cost = { state: "partial", value: [{ amount: "2.34", currency: "CRED" }],
      basis: "部分账本", hasMoreBilling: true };
    return snapshot;
  });
  session.setForeground(true);
  const detach = session.attach();
  try {
    await session.refresh();
    assert.equal(session.current().metrics.cost.basis, "部分账本");
    assert.equal(session.current().metrics.cost.hasMoreBilling, true);
    mock.timers.tick(60_000);
    await Promise.resolve();
    assert.equal(reads, 1);
  } finally {
    detach();
    session.dispose();
  }
});

test("left sidebar follows a unique focused handle and hides unmatched or ambiguous readings", () => {
  type Composers = Parameters<typeof findFocusedAgent>[0];
  type Handle = ReturnType<Composers>[number];
  const a = { context: "agent" } as Handle;
  const b = { ...a };
  const handles = new Map([["a", a], ["b", b]]);
  let focused: Handle | undefined;
  const composers: Composers = selector => {
    const handle = "focused" in selector ? focused : handles.get(selector.agentId);
    return handle ? [handle] : [];
  };
  assert.equal(findFocusedAgent(composers, handles.keys()), null);
  focused = a;
  assert.equal(findFocusedAgent(composers, handles.keys()), "a");
  focused = b;
  assert.equal(findFocusedAgent(composers, handles.keys()), "b");
  focused = { ...b };
  assert.equal(findFocusedAgent(composers, handles.keys()), null);
  focused = a;
  handles.set("b", a);
  assert.equal(findFocusedAgent(composers, handles.keys()), null);
});

test("desktop copy refuses a changed focus, rebinding or a duplicate ID on another host", async () => {
  const shown: SessionBinding = { serverId: "first", workspaceId: "workspace", agentId: "agent", runtimeId: "codex-thread" };
  let current: SessionBinding | undefined = shown;
  const copied: string[] = [];
  const copy = async (id: string) => { copied.push(id); };
  assert.equal(sameTarget(shown, "second", shown), false);
  assert.equal(await copyFocusedSessionId(shown, () => current, copy), "copied");
  for (const replacement of [undefined, { ...shown, runtimeId: "different-thread" }, { ...shown, serverId: "second" }]) {
    current = replacement;
    assert.equal(await copyFocusedSessionId(shown, () => current, copy), "unavailable");
  }
  assert.equal(await copyFocusedSessionId(shown, () => shown, async () => { throw Error("Clipboard denied"); }), "denied");
  assert.deepEqual(copied, ["codex-thread"]);
});

test("a removed or unauthorized session cannot restore a prior performance sample", async () => {
  const key = "revoked-performance-sample";
  const session = createSession(async () => fixtureSnapshot(1), Date.now, key);
  await session.refresh();
  session.dispose(true);
  const removed = createSession(async () => emptySnapshot("unlinked"), Date.now, key);
  assert.equal(pillReadingText(pillLabel(removed.current().metrics)), "");
  await removed.refresh();
  removed.dispose();
  const relinked = createSession(async () => fixtureSnapshot(2), Date.now, key);
  assert.equal(pillReadingText(pillLabel(relinked.current().metrics)), "");
  await relinked.refresh();
  assert.equal(relinked.current().metrics.ttft.observedAt, 2);
  relinked.dispose(true);
});

test("daemon coalesces the same subject and discards an in-flight result after a fork", async () => {
  const entered = deferred<void>();
  const result = deferred<ReturnType<typeof fixtureSnapshot>>();
  let calls = 0;
  const handler = createSnapshotHandler(async () => {
    calls++;
    entered.resolve();
    return await result.promise;
  });
  const target = { workspaceId: "w", agentId: "a" };
  const current: Subject = { ...target, serverId: "s", workspaceRoot: "/fixture", threadId: "a" };
  let resolutions = 0;
  const resolve = async () => { resolutions++; return { ...current }; };
  const scope = {};
  const first = handler.read(target, resolve, scope);
  const same = handler.read(target, () => resolve(), scope);
  await entered.promise;
  current.threadId = "b";
  result.resolve(fixtureSnapshot(3));
  assert.equal((await first).metrics.input.state, "unlinked");
  assert.equal((await same).metrics.input.state, "unlinked");
  assert.equal(calls, 1);
  assert.equal(resolutions, 2);
  handler.stop();
  assert.equal((await handler.read(target, resolve)).metrics.input.state, "error");
});

test("a workspace mismatch yields no reads and independent hosts do not share results", async () => {
  const target = { workspaceId: "w", agentId: "a" };
  let calls = 0;
  const handler = createSnapshotHandler(async subject => {
    calls++;
    return fixtureSnapshot(subject.serverId === "s1" ? 1 : 2);
  });
  assert.equal((await handler.read(target, async () => null)).metrics.input.state, "unlinked");
  assert.equal(calls, 0);
  const snapshots = await Promise.all(["s1", "s2"].map(serverId => handler.read(target, async () => ({
    ...target, serverId, workspaceRoot: "/fixture", threadId: "t",
  }))));
  assert.deepEqual(snapshots.map(s => s.metrics.input.observedAt), [1, 2]);
});

test("daemon saturation is explicit and recovers after active reads finish", async () => {
  const pending = deferred<ReturnType<typeof fixtureSnapshot>>();
  let calls = 0;
  const handler = createSnapshotHandler(async () => {
    calls++;
    return pending.promise;
  });
  const resolve = async (target: { workspaceId: string; agentId: string }): Promise<Subject> => ({
    ...target, serverId: "s", workspaceRoot: "/fixture", threadId: target.agentId,
  });
  try {
    const active = Array.from({ length: 8 }, (_, i) =>
      handler.read({ workspaceId: "w", agentId: `a${i}` }, resolve));
    await Promise.resolve();
    const target = { workspaceId: "w", agentId: "next" };
    assert.deepEqual(await handler.read(target, resolve), emptySnapshot("rate-limited"));
    assert.equal(calls, 8);
    pending.resolve(fixtureSnapshot(1));
    await Promise.all(active);
    assert.equal((await handler.read(target, resolve)).metrics.input.observedAt, 1);
    assert.equal(calls, 9);
  } finally {
    handler.stop();
  }
});

test("unresolved identity reads share the eight-slot deadline and cannot publish after timeout", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = deferred<Subject | null>();
  let reads = 0;
  const handler = createSnapshotHandler(async () => { reads++; return fixtureSnapshot(2); });
  const scope = {};
  const calls = Array.from({ length: 8 }, (_, i) =>
    handler.read({ workspaceId: "workspace", agentId: String(i) }, () => delayed.promise, scope));
  const ninth = await handler.read({ workspaceId: "workspace", agentId: "ninth" }, () => delayed.promise, scope);
  assert.equal(ninth.metrics.input.state, "rate-limited");
  mock.timers.tick(60_000);
  const timedOut = await Promise.all(calls);
  assert.ok(timedOut.every(value => value.metrics.input.state === "error"));
  delayed.resolve({ workspaceId: "workspace", agentId: "old", serverId: "host", threadId: "old", workspaceRoot: "/old" });
  await Promise.resolve();
  assert.equal(reads, 0);
  const target = { workspaceId: "workspace", agentId: "ninth" };
  const current = await handler.read(target, async () => ({
    ...target, serverId: "host", threadId: "current", workspaceRoot: "/current",
  }), scope);
  assert.equal(current.metrics.input.observedAt, 2);
  handler.stop();
});

test("the read deadline aborts supported source work and releases coalescing for the next request", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const delayed = deferred<ReturnType<typeof fixtureSnapshot>>();
  let signal: AbortSignal | undefined;
  let calls = 0;
  const handler = createSnapshotHandler(async (_subject, _legacy, requestSignal) => {
    signal = requestSignal;
    return ++calls === 1 ? delayed.promise : fixtureSnapshot(2);
  });
  const target = { workspaceId: "workspace", agentId: "agent" };
  const resolve = async () => ({ ...target, serverId: "host", threadId: "thread", workspaceRoot: "/project" });
  const pending = handler.read(target, resolve);
  for (let i = 0; i < 4; i++) await Promise.resolve();
  mock.timers.tick(60_000);
  assert.equal((await pending).metrics.input.state, "error");
  assert.equal(signal?.aborted, true);
  const next = handler.read(target, resolve);
  delayed.resolve(fixtureSnapshot(1));
  assert.equal((await next).metrics.input.observedAt, 2);
  assert.equal(calls, 2);
  handler.stop();
});

test("a cleaned-up client does not dispatch an already queued refresh", async () => {
  let calls = 0;
  const session = createSession(async () => {
    calls++;
    return fixtureSnapshot(1);
  });
  const pending = session.refresh();
  session.dispose();
  await pending;
  assert.equal(calls, 0);
});
