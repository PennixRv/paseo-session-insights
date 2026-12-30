import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { observeCollaboration } from "../client/collaboration-state.ts";
import { activityCoverage, collaborationPill, delegationRowKey, delegationStages, executionText, historyLabel, lastVerifiedActivity, newTeamworkFailures, selectedDelegationRow, teamworkPanelRows, teamworkRowText, teamworkStages } from "../client/collaboration-presentation.ts";
import { createCollaborationReader } from "../server/collaboration.ts";
import { teamworkRow, unavailableCollaboration } from "../shared/collaboration.ts";

const target = { agentId: "controller", workspaceId: "parent" };
const start = { root: "/project", serverId: "host", thread: "thread" };
const childId = "child-id";
const attempt = "1".repeat(32);
const digest = "2".repeat(64);

test("Paseo duration units are distinct from Shanghai clock time, including across midnight", () => {
  const startedAt = Date.parse("2026-12-28T06:35:08Z");
  const now = startedAt + 60_000;
  for (const [seconds, label] of [[0, "0s"], [47, "47s"], [60, "1m"], [754, "12m 34s"],
    [3600, "1h"], [3901, "1h 5m"], [90000, "25h"]] as const) {
    const text = executionText({ startedAt, elapsedMs: seconds * 1000 }, now);
    assert.equal(text.text, `14:35:08·${label}`);
  }
  assert.equal(executionText({ startedAt }, now).text, "14:35:08·—");
  assert.equal(executionText(undefined, now).text, "—");
  assert.equal(executionText({ startedAt, elapsedMs: 90000000 }, now + 86400000).text, "12/28 14:35:08·25h");
  assert.equal(executionText({ startedAt }, Date.parse("2027-01-01T00:00:00Z")).text, "2026/12/28 14:35:08·—");
});

test("terminal states never keep either activity pill on the rail; a new run restores it", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = value.teamwork.activeCoverage = "complete";
  value.delegation.counts.integrated = 2;
  value.delegation.counts.retained = 1;
  value.teamwork.counts.settled = 8;
  value.teamwork.counts.settled_failed = 1;
  assert.equal(collaborationPill("delegation", value, false, true), null);
  assert.equal(collaborationPill("teamwork", value, false, true), null);
  assert.equal(collaborationPill("teamwork", value, false, true, true), null);
  assert.equal(collaborationPill("teamwork", value, false, false), null);
  value.delegation.counts.running = 2;
  value.delegation.counts.reconciling = 1;
  value.delegation.counts.pending = 1;
  value.delegation.counts.preparing = 1;
  value.delegation.counts.candidate = 1;
  value.teamwork.counts.needs_reconciliation = 1;
  value.teamwork.counts.running = 3;
  value.teamwork.counts.queued = 1;
  value.teamwork.counts.awaiting_review = 2;
  value.teamwork.counts.settling = 1;
  value.teamwork.counts.idle = 3;
  assert.deepEqual(collaborationPill("delegation", value, false, true)?.parts.map(({ mark, count }) => [mark, count]),
    [["review", 1], ["reconciling", 1], ["running", 2], ["pending", 1], ["preparing", 1]]);
  assert.deepEqual(collaborationPill("teamwork", value, false, true)?.parts.map(({ mark, count }) => [mark, count]),
    [["blocked", 1], ["review", 2], ["running", 3], ["reconciling", 1], ["pending", 1], ["idle", 3]]);
});

test("history uses verified totals, not the length of the first page", () => {
  const value = unavailableCollaboration(start.thread);
  value.teamwork.coverage = value.delegation.coverage = "complete";
  value.teamwork.historyCoverage = "complete";
  value.teamwork.counts.settled = 129;
  value.teamwork.counts.settled_failed = 2;
  value.teamwork.historyMore = value.delegation.more = true;
  assert.equal(historyLabel("teamwork", value, false), "查看已结束（131）");
  assert.equal(historyLabel("delegation", value, false), "查看已结束");
  assert.equal(historyLabel("teamwork", value, true), "查看进行中");
  assert.equal(historyLabel("delegation", undefined, true), "查看进行中");
  value.teamwork.coverage = "partial";
  assert.equal(historyLabel("teamwork", value, false), "查看已结束");
});

test("history and empty or unverified reads never add an activity pill", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = value.teamwork.activeCoverage = "complete";
  value.delegation.more = value.teamwork.more = true;
  value.teamwork.counts.settled = 128;
  value.teamwork.counts.idle = 4;
  assert.equal(collaborationPill("delegation", value, false, true), null);
  assert.equal(collaborationPill("teamwork", value, false, true), null);
  assert.equal(collaborationPill("teamwork", undefined, false, true), null);
  assert.equal(collaborationPill("teamwork", undefined, true, true), null);
  assert.equal(collaborationPill("teamwork", undefined, false, false), null);
  value.delegation.coverage = "partial";
  assert.equal(collaborationPill("delegation", value, false, true), null);
  value.teamwork.coverage = value.teamwork.activeCoverage = "partial";
  assert.equal(collaborationPill("teamwork", value, false, true), null);
});

test("offline and stale readings retain explicitly uncertain counts without advertising live work", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = value.teamwork.activeCoverage = "complete";
  value.delegation.counts.running = 2;
  value.teamwork.counts.awaiting_review = 3;
  for (const kind of ["delegation", "teamwork"] as const) {
    assert.equal(collaborationPill(kind, value, false, true)?.parts.length, 1);
    assert.equal(collaborationPill(kind, value, true, true)?.parts.length, 1);
    assert.equal(collaborationPill(kind, value, true, true)?.uncertain, true);
    assert.equal(collaborationPill(kind, value, false, false)?.uncertain, true);
    assert.match(lastVerifiedActivity(kind, value)!.text, / [23]$/);
  }
});

test("incomplete current activity keeps the last complete count, never its partial count or an invented zero", () => {
  const previous = unavailableCollaboration(start.thread);
  previous.teamwork.coverage = previous.teamwork.activeCoverage = "complete";
  previous.teamwork.counts.running = 7;
  const incomplete = unavailableCollaboration(start.thread);
  incomplete.teamwork.coverage = incomplete.teamwork.activeCoverage = "partial";
  incomplete.teamwork.counts.running = 2;
  assert.deepEqual(collaborationPill("teamwork", incomplete, false, true, true, previous)?.parts.map(part => part.count), [7]);
  const zero = unavailableCollaboration(start.thread);
  zero.teamwork.coverage = zero.teamwork.activeCoverage = "complete";
  assert.equal(collaborationPill("teamwork", zero, false, true, true, previous), null);
});

test("both panels separate five-character lifecycle labels from dynamic information", () => {
  const row = { scope: "project", project: "project", channel: "review", generation: "1", revision: 1,
    batch: "review", assignment: "组件审查", member: "reviewer", state: "awaiting_review" } as const;
  assert.deepEqual(teamworkRowText(row), { title: "组件审查", status: "报告处理中", lifecycle: "报告处理中", details: "" });
  assert.equal(teamworkRowText({ ...row, report: "awaiting_review" }).status, "报告待验收");
  assert.equal(teamworkRowText({ ...row, state: "settled", report: "accepted" }).status, "报告已接受");
  assert.equal(teamworkRowText({ ...row, assignment: null, member: null, state: "settling" }).lifecycle, "批次结算中");
  assert.equal(teamworkRowText({ ...row, assignment: null, member: null, state: "needs_reconciliation" }).lifecycle, "批次待核对");
  for (const stage of [...Object.values(delegationStages), ...Object.values(teamworkStages)])
    assert.equal([...stage.label].length, 5, stage.label);
  const settled = { ...row, state: "settled" } as const;
  const failed = { ...row, state: "settled_failed" } as const;
  assert.equal(teamworkRowText({ ...failed, report: "missing", termination: "execution_budget_elapsed" }).status, "执行超时 · 未交报告");
  assert.equal(teamworkRowText({ ...failed, report: "invalid" }).status, "报告不合格");
  assert.equal(teamworkRowText({ ...failed, report: "missing", failure: "transport" }).status, "工作未通过 · 未交报告 · 连接中断");
  assert.deepEqual(teamworkPanelRows([row, settled, failed], false), [row]);
  assert.deepEqual(teamworkPanelRows([row, settled, failed], true), [settled, failed]);
});

test("a proven failure in a partial history is shown once, without replaying older failures", () => {
  const row = { scope: "project", project: "project", channel: "review", generation: "1", revision: 1,
    batch: "review", assignment: "组件审查", member: "reviewer", state: "settled_failed", endedAt: 25 } as const;
  const old = { ...row, attempt: "old", endedAt: 10 };
  const fresh = { ...row, attempt: "new" };
  const seen = new Set<string>();
  assert.deepEqual(newTeamworkFailures([old, fresh], 20, false, seen), [fresh]);
  assert.deepEqual(newTeamworkFailures([old, fresh], 20, true, seen), []);
  const other = { ...fresh, scope: "global" } as const;
  assert.deepEqual(newTeamworkFailures([other], 20, false, seen), [other]);
  assert.notEqual(teamworkRowText(fresh, [fresh, other]).title, teamworkRowText(other, [fresh, other]).title);
});

test("remount preserves only exact-binding activity counts until fresh settlement", async () => {
  const active = unavailableCollaboration(start.thread);
  active.teamwork.coverage = active.delegation.coverage = active.teamwork.activeCoverage = "complete";
  active.teamwork.counts.running = 2;
  active.delegation.counts.running = 1;
  const first = observeCollaboration(start.thread, async () => active, 5000, "same-target");
  const detach = first.attach();
  await first.refresh();
  detach();
  first.dispose(false);
  const complete = unavailableCollaboration(start.thread);
  complete.teamwork.coverage = complete.delegation.coverage = complete.teamwork.activeCoverage = "complete";
  const reopened = observeCollaboration(start.thread, async () => complete, 5000, "same-target");
  const other = observeCollaboration(start.thread, async () => complete, 5000, "different-target");
  assert.equal(other.get().value, undefined);
  const cached = reopened.get();
  assert.equal(cached.refreshing, true);
  for (const kind of ["teamwork", "delegation"] as const) {
    assert.equal(cached.lastVerified?.[kind].rows.length, 0);
    const retained = collaborationPill(kind, cached.lastVerified, cached.stale, true);
    assert.equal(retained?.uncertain, true);
    assert.deepEqual(retained?.parts.map(part => part.count), [kind === "teamwork" ? 2 : 1]);
  }
  const close = reopened.attach();
  const fresh = await reopened.refresh();
  assert.equal(collaborationPill("teamwork", fresh.value, fresh.stale, true), null);
  assert.equal(collaborationPill("delegation", fresh.value, fresh.stale, true), null);
  close();
  reopened.dispose();
  other.dispose();
});

test("both rails stay quiet across zero, interrupted polls and reconnects, and only retire known activity on a complete zero", async () => {
  for (const kind of ["delegation", "teamwork"] as const) {
    const zero = unavailableCollaboration(start.thread);
    zero.delegation.controller = "parent";
    zero[kind].coverage = "complete";
    zero.teamwork.activeCoverage = "complete";
    const partial = structuredClone(zero);
    partial[kind].coverage = "partial";
    partial.teamwork.activeCoverage = "partial";
    const active = structuredClone(zero);
    active[kind].counts.running = 1;
    const unavailable = unavailableCollaboration(start.thread);
    const replies = [zero, partial, unavailable, zero, active, partial, unavailable, zero, partial, active];
    const observer = observeCollaboration(start.thread, async () => replies.shift()!, 2000, `idle-regression-${kind}`, kind);
    const rail = () => {
      const reading = observer.get();
      return collaborationPill(kind, reading.value, reading.stale, true, reading.hadActivity);
    };
    const detach = observer.attach();
    try {
      for (let i = 0; i < 4; i++) {
        const poll = observer.refresh();
        assert.equal(rail(), null);
        await poll;
        assert.equal(rail(), null);
      }
      await observer.refresh();
      assert.equal(rail()?.parts[0].count, 1);
      await observer.refresh();
      assert.equal(observer.get().value?.[kind].counts.running, 0);
      assert.equal(rail()?.uncertain, true);
      await observer.refresh();
      assert.deepEqual(rail(), { parts: [], uncertain: true });
      await observer.refresh();
      assert.equal(rail(), null);
      observer.setForeground(false);
      observer.setForeground(true);
      assert.equal(rail(), null);
      await observer.refresh();
      assert.equal(rail(), null);
      await observer.refresh();
      assert.equal(rail()?.parts[0].count, 1);
    } finally {
      detach();
      observer.dispose();
    }
  }
});

test("partial activity after a verified zero stays visible without counts until a complete zero", async () => {
  for (const kind of ["teamwork", "delegation"] as const) {
    const zero = unavailableCollaboration(start.thread);
    zero[kind].coverage = zero.teamwork.activeCoverage = "complete";
    const partial = structuredClone(zero);
    partial[kind].coverage = partial.teamwork.activeCoverage = "partial";
    partial[kind].counts.running = 3;
    const missing = unavailableCollaboration(start.thread);
    const active = structuredClone(zero);
    active[kind].counts.running = 3;
    const replies = [zero, partial, missing, active, { ...active, thread: "other" }, active, zero];
    const observer = observeCollaboration(start.thread, async () => replies.shift()!, 5000, `partial-start-${kind}`, kind);
    const detach = observer.attach();
    const read = async () => {
      const reading = await observer.refresh();
      return collaborationPill(kind, reading.value, reading.stale, true, reading.hadActivity);
    };
    try {
      assert.equal(await read(), null);
      assert.deepEqual(await read(), { parts: [], uncertain: true });
      assert.deepEqual(await read(), { parts: [], uncertain: true });
      assert.equal((await read())?.parts[0].count, 3);
      assert.equal(await read(), null);
      assert.equal((await read())?.parts[0].count, 3);
      assert.equal(await read(), null);
    } finally {
      detach();
      observer.dispose();
    }
  }
});
const delegation = {
  version: 2, owner: start.thread, serverId: start.serverId, controller: "parent-task", observedAt: 1, coverage: "complete", more: false,
  rows: [{ childId, task: "child", title: "工作包", attempt, stage: "candidate", agentId: "child-agent", workspaceId: "child-workspace",
    binding: digest, control: digest, serverId: start.serverId, reconciling: false,
    archived: false, archiveable: false, evidence: ".trellis/tasks/child" }],
};
function fakePaseo(getAttempt: () => string, status = "idle", activeTurn?: {turnId: string; startedAt: string}) {
  return { agents: { ref(id: string) {
    return { address: { serverId: "host", agentId: id },
      refresh: async () => ({ agent: {
        id, status, activeTurn, archivedAt: null, workspaceId: "child-workspace",
        labels: { "trellis.attempt": getAttempt(), "trellis.control": digest, "trellis.child": childId },
      } }) };
  } } } as unknown as PluginHandlerContext["paseo"];
}

test("delegation history overflow never makes complete current activity uncertain, and pages retain package identity", async () => {
  const calls: string[][] = [];
  const reader = createCollaborationReader(async () => start, async args => {
    calls.push(args);
    const historyPage = args.includes("--history-page") ? Number(args[args.indexOf("--history-page") + 1]) : undefined;
    return {
      ...delegation, more: historyPage === undefined, activeCoverage: "complete", currentMore: false,
      historyCoverage: "complete", historyMore: historyPage === undefined, historyPage,
      rows: [{ ...delegation.rows[0], packageId: historyPage ? "earlier-package" : "current-package",
        ...(historyPage ? { stage: "integrated", agentId: null, workspaceId: null } : {}) }],
    };
  }, new AbortController().signal);
  const paseo = fakePaseo(() => attempt);
  const current = await reader(paseo, target, "delegation");
  assert.equal(activityCoverage("delegation", current), "complete");
  assert.equal(current.delegation.more, false);
  assert.equal(collaborationPill("delegation", current, false, true)?.parts[0].count, 1);
  assert.equal(historyLabel("delegation", current, false), "查看已结束");
  const history = await reader(paseo, target, "delegation", false, 2);
  assert.equal(history.delegation.coverage, "complete");
  assert.equal(history.delegation.rows[0].stage, "integrated");
  assert.equal(history.delegation.rows[0].packageId, "earlier-package");
  assert.equal(history.delegation.rows[0].conversation, null);
  assert.equal(history.delegation.more, false);
  assert.equal(calls.filter(args => args.includes("--history-page")).length, 2);
  assert.equal(current.delegation.rows[0].packageId, "current-package");
});

test("an unconfirmed history page cannot become a complete empty delegation view", async () => {
  const reader = createCollaborationReader(async () => start, async () => ({
    ...delegation, historyPage: 1, rows: [],
    activeCoverage: "complete", historyCoverage: "complete", currentMore: false, historyMore: false,
  }), new AbortController().signal);
  const view = await reader(fakePaseo(() => attempt), target, "delegation", false, 2);
  assert.equal(view.delegation.coverage, "unavailable");
});

test("collaboration identity reads consume capacity and timeout without dispatching late work", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (value: typeof start) => void;
  const delayed = new Promise<typeof start>(done => { finish = done; });
  let resolutions = 0;
  let commands = 0;
  const read = createCollaborationReader(async () => { resolutions++; return delayed; },
    async () => { commands++; throw Error("must not dispatch"); }, new AbortController().signal);
  const paseo = fakePaseo(() => attempt);
  const pending = Array.from({ length: 4 }, (_, i) =>
    read(paseo, { ...target, agentId: String(i) }, "teamwork"));
  await assert.rejects(read(paseo, target, "teamwork"), /capacity/);
  assert.equal(resolutions, 4);
  const rejected = pending.map(value => assert.rejects(value, /stopped/));
  mock.timers.tick(60_000);
  await Promise.all(rejected);
  finish(start);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(commands, 0);
  assert.equal((await read(paseo, target, "teamwork")).thread, start.thread);
  assert.equal(resolutions, 6);
});

test("collaboration cancellation aborts commands and never resolves a new identity after late verification", async ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let finish!: (value: typeof delegation) => void;
  const delayed = new Promise<typeof delegation>(done => { finish = done; });
  let resolutions = 0;
  let commands = 0;
  let commandSignal: AbortSignal | undefined;
  const read = createCollaborationReader(async () => { resolutions++; return start; },
    async (_args, _cwd, _timeout, signal) => {
      commandSignal = signal;
      return ++commands === 2 ? delayed : delegation;
    }, new AbortController().signal);
  const pending = read(fakePaseo(() => attempt), target, "delegation");
  for (let i = 0; i < 30; i++) await Promise.resolve();
  assert.equal(commands, 2);
  const rejected = assert.rejects(pending, /stopped/);
  mock.timers.tick(60_000);
  await rejected;
  assert.equal(commandSignal?.aborted, true);
  finish(delegation);
  for (let i = 0; i < 30; i++) await Promise.resolve();
  assert.equal(resolutions, 1);
});

test("only the consumed execution turn supplies a delegation clock", async () => {
  const turn = { turnId: "current", startedAt: "2026-12-28T06:35:08Z" };
  const startedAt = Date.parse(turn.startedAt);
  const read = createCollaborationReader(async () => start, async () => ({
    ...delegation, rows: [{ ...delegation.rows[0], stage: "running", executionTurnId: turn.turnId }],
  }), new AbortController().signal);
  const now = Date.now;
  Date.now = () => startedAt + 754_000;
  try {
    const project = async (active?: typeof turn) =>
      (await read(fakePaseo(() => attempt, "running", active), target, "delegation")).delegation.rows[0];
    const current = await project(turn);
    assert.deepEqual(current.execution, { startedAt, elapsedMs: 754_000 });
    assert.ok(!("executionTurnId" in current));
    assert.equal((await project({ ...turn, turnId: "newer" })).execution, undefined);
    assert.equal((await project({ ...turn, turnId: "newer" })).stage, "blocked");
    assert.equal((await project()).execution, undefined);
    assert.equal((await project()).stage, "blocked");
  } finally {
    Date.now = now;
  }
});

test("consumed implementation is running only with its actual controlled native turn", async () => {
  const controlled = { turnId: "controlled", startedAt: "2026-12-28T06:35:08Z" };
  for (const status of ["idle", "error", "closed", "running"]) {
    const read = createCollaborationReader(async () => start, async () => ({
      ...delegation, rows: [{ ...delegation.rows[0], stage: "running", executionTurnId: controlled.turnId }],
    }), new AbortController().signal);
    const active = status === "running" ? controlled : undefined;
    const result = await read(fakePaseo(() => attempt, status, active), target, "delegation");
    assert.equal(result.delegation.rows[0].stage, status === "running" ? "running" :
      status === "closed" ? "reconciling" : "blocked");
    assert.equal(result.delegation.counts.running, status === "running" ? 1 : 0);
  }
});

test("a reuse label transfer during controller readback removes the old conversation", async () => {
  let label = attempt;
  let reads = 0;
  const read = createCollaborationReader(async () => start, async () => {
    if (++reads === 2) label = "3".repeat(32);
    return delegation;
  }, new AbortController().signal);
  const result = await read(fakePaseo(() => label), target, "delegation");
  assert.equal(result.delegation.rows[0].conversation, null);
  assert.equal(result.delegation.coverage, "partial");
});

test("two callers share a read; a replaced attempt cannot open its old conversation", async () => {
  let activeAttempt = attempt;
  let calls = 0;
  const paseo = fakePaseo(() => activeAttempt);
  const read = createCollaborationReader(async () => start, async args => {
    calls++;
    if (args[0] === "task") return delegation;
    throw new Error("teamwork read unavailable");
  }, new AbortController().signal);
  const [one, two] = await Promise.all([read(paseo, target), read(paseo, target)]);
  assert.equal(calls, 3);
  assert.equal(one, two);
  assert.equal(one.delegation.rows[0].conversation?.agentId, "child-agent");
  assert.equal(one.delegation.counts.candidate, 1);
  const selection = { key: delegationRowKey(one.delegation.rows[0]), controller: one.delegation.controller };
  assert.equal(selectedDelegationRow(one.delegation, selection)?.conversation?.agentId, "child-agent");
  assert.equal(selectedDelegationRow({ ...one.delegation, controller: "new-task" }, selection), undefined);
  assert.equal(selectedDelegationRow({
    ...one.delegation, rows: [{ ...one.delegation.rows[0], attempt: "3".repeat(32) }],
  }, selection), undefined);
  assert.equal(one.teamwork.coverage, "unavailable");
  activeAttempt = "3".repeat(32);
  const replaced = await read(paseo, target);
  assert.equal(replaced.delegation.rows[0].conversation, null);
  assert.equal(replaced.delegation.rows[0].evidence, ".trellis/tasks/child");
});

test("an actionable delegation cannot survive a task switch within the same thread", async () => {
  let reads = 0;
  const read = createCollaborationReader(async () => start, async args => {
    if (args[0] !== "task") throw new Error("teamwork not involved");
    return reads++ === 0 ? delegation : { ...delegation, controller: "new-task", rows: [] };
  }, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target);
  assert.equal(result.thread, start.thread);
  assert.equal(result.delegation.coverage, "unavailable");
  assert.deepEqual(result.delegation.rows, []);
});

test("rows without a conversation are withdrawn when the controller changes", async () => {
  let reads = 0;
  const read = createCollaborationReader(async () => start, async () => reads++ === 0
    ? { ...delegation, rows: [{ ...delegation.rows[0], agentId: null, workspaceId: null }] }
    : { ...delegation, controller: "new-task", rows: [] }, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target, "delegation");
  assert.equal(result.delegation.controller, "new-task");
  assert.deepEqual(result.delegation.rows, []);
});

test("an explicit action check does not share an earlier observation", async () => {
  let release!: (value: unknown) => void;
  const waiting = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const read = createCollaborationReader(async () => start, async () => calls++ === 0
    ? waiting : { ...delegation, controller: "new-task", rows: [] }, new AbortController().signal);
  const paseo = fakePaseo(() => attempt);
  const earlier = read(paseo, target, "delegation");
  await Promise.resolve();
  const current = await read(paseo, target, "delegation", true);
  assert.equal(current.delegation.controller, "new-task");
  assert.deepEqual(current.delegation.rows, []);
  release(delegation);
  assert.deepEqual((await earlier).delegation.rows, []);
});

test("unknown rows do not erase known Teamwork activity or history", async () => {
  const base = { scope: "project", project: "p", channel: "channel", generation: "gen",
    revision: 10, batch: "batch", assignment: "work", member: "reviewer", attempt: "a" };
  const row = { ...base, state: "awaiting_review", report: "awaiting_review", execution: { startedAt: 10, elapsedMs: 90 } };
  const terminal = { ...base, assignment: "previous", state: "settled", report: "accepted" };
  const team = {
    ...unavailableCollaboration(start.thread).teamwork, version: 2, owner: start.thread,
    coverage: "complete", activeCoverage: "complete", historyCoverage: "complete",
    rows: [row, { ...base, assignment: "new", state: "future_state" }, terminal],
    counts: { ...unavailableCollaboration(start.thread).teamwork.counts, awaiting_review: 1, settled: 1, future_state: 1 },
    history: [terminal, { ...terminal, report: "future_report" }], historyMore: true,
  };
  const read = createCollaborationReader(async () => start, async () => team, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target, "teamwork");
  assert.equal(result.teamwork.coverage, "partial");
  assert.equal(result.teamwork.activeCoverage, "partial");
  assert.equal(result.teamwork.historyCoverage, "partial");
  assert.deepEqual(result.teamwork.rows, [row, terminal]);
  assert.deepEqual(result.teamwork.history, [terminal]);
  assert.equal(result.teamwork.historyMore, true);
  assert.equal(result.teamwork.counts.awaiting_review, 1);
});

test("verified retired-capacity rows survive mixed activity without relaxing unknown fields", async () => {
  const base = { scope: "project", project: "p", channel: "channel", generation: "gen",
    revision: 10, batch: "batch", assignment: "work", member: "reviewer", attempt: "a" };
  const running = { ...base, state: "running", execution: { startedAt: 10, elapsedMs: 90 } };
  const retired = { ...base, assignment: "old", state: "settled_failed", capacityRetired: true };
  assert.equal(teamworkRow.safeParse({ ...retired, capacityRetired: false }).success, false);
  assert.equal(teamworkRow.safeParse({ ...retired, unsupported: true }).success, false);
  const team = {
    ...unavailableCollaboration(start.thread).teamwork, version: 2, owner: start.thread,
    coverage: "complete", activeCoverage: "complete", historyCoverage: "complete",
    rows: [retired, running],
    counts: { ...unavailableCollaboration(start.thread).teamwork.counts, running: 1, settled_failed: 1 },
    history: [retired], historyMore: false,
  };
  const read = createCollaborationReader(async () => start, async () => team, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target, "teamwork");
  assert.equal(result.teamwork.coverage, "complete");
  assert.equal(result.teamwork.activeCoverage, "complete");
  assert.deepEqual(result.teamwork.rows, [retired, running]);
  assert.deepEqual(result.teamwork.history, [retired]);
  assert.equal(result.teamwork.counts.running, 1);
  assert.equal(result.teamwork.counts.settled_failed, 1);
  const partial = createCollaborationReader(async () => start, async () => ({
    ...team, coverage: "partial", activeCoverage: "partial",
  }), new AbortController().signal);
  assert.equal((await partial(fakePaseo(() => attempt), target, "teamwork")).teamwork.activeCoverage, "partial");
});

test("a changed review stage cannot remain visible as the earlier candidate", async () => {
  let calls = 0;
  const read = createCollaborationReader(async () => start, async () => calls++ === 0 ? delegation :
    { ...delegation, rows: [{ ...delegation.rows[0], stage: "blocked" }] }, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target, "delegation");
  assert.equal(result.delegation.rows.some(row => row.stage === "candidate"), false);
  assert.equal(result.delegation.coverage, "partial");
});

test("a slow Paseo projection never holds a Teamwork read", async () => {
  let finish!: (value: unknown) => void;
  const delayed = new Promise(resolve => { finish = resolve; });
  const team = { ...unavailableCollaboration(start.thread).teamwork, version: 2, owner: start.thread, coverage: "complete" };
  const read = createCollaborationReader(async () => start,
    async args => args[0] === "task" ? delayed : team, new AbortController().signal);
  const paseo = fakePaseo(() => attempt);
  const pending = read(paseo, target, "delegation");
  const results = await Promise.all([read(paseo, target, "teamwork"), read(paseo, target, "teamwork")]);
  assert.equal(results[0], results[1]);
  assert.equal(results[0].teamwork.coverage, "complete");
  finish(delegation);
  assert.equal((await pending).delegation.rows[0].conversation?.agentId, "child-agent");
});

test("changed controller thread discards both projections and never exposes stale rows", async () => {
  let observations = 0;
  const read = createCollaborationReader(async () => observations++ === 0 ? start : { ...start, thread: "next" },
    async () => delegation, new AbortController().signal);
  const result = await read(fakePaseo(() => attempt), target);
  assert.equal(result.thread, null);
  assert.equal(result.delegation.rows.length, 0);
  assert.equal(result.teamwork.coverage, "unavailable");
});

test("the final publication rejects root or server changes during the last delegation readback", async () => {
  for (const change of [{ root: "/different-project" }, { serverId: "replacement-host" }]) {
    let subject = start;
    let calls = 0;
    const read = createCollaborationReader(async () => subject, async () => {
      if (++calls === 2) subject = { ...start, ...change };
      return delegation;
    }, new AbortController().signal);
    const result = await read(fakePaseo(() => attempt), target, "delegation");
    assert.equal(calls, 2);
    assert.equal(result.thread, null);
    assert.deepEqual(result.delegation.rows, []);
    assert.equal(result.delegation.coverage, "unavailable");
  }
});

test("two mounted pills and the panel share the observer and hidden reads cannot publish", async () => {
  let resolve!: (value: ReturnType<typeof unavailableCollaboration>) => void;
  let calls = 0;
  const observer = observeCollaboration(start.thread, () => {
    calls++;
    return new Promise(complete => { resolve = complete; });
  });
  const first = observer.attach();
  const second = observer.attach();
  const reading = observer.refresh();
  await Promise.resolve();
  assert.equal(calls, 1);
  first();
  second();
  resolve(unavailableCollaboration(start.thread));
  assert.equal((await reading).stale, true);
  assert.equal(observer.get().value, undefined);
  observer.dispose();
});

test("the last surface may detach before the queued RPC starts", async () => {
  let calls = 0;
  const observer = observeCollaboration(start.thread, async () => {
    calls++;
    return unavailableCollaboration(start.thread);
  });
  const detach = observer.attach();
  const request = observer.refresh();
  detach();
  await request;
  assert.equal(calls, 0);
  observer.dispose();
});
test("remount waits for the old request and obtains a fresh view without a second in-flight read", async () => {
  const pending: ((value: ReturnType<typeof unavailableCollaboration>) => void)[] = [];
  const observer = observeCollaboration(start.thread,
    () => new Promise(complete => { pending.push(complete); }));
  const first = observer.attach();
  const oldRequest = observer.refresh();
  await Promise.resolve();
  first();
  const reopened = observer.attach();
  assert.equal(pending.length, 1);
  pending[0](unavailableCollaboration(start.thread, 1));
  await oldRequest;
  assert.equal(pending.length, 2);
  assert.equal(observer.get().value, undefined);
  const freshRequest = observer.refresh();
  pending[1](unavailableCollaboration(start.thread, 2));
  assert.equal((await freshRequest).value?.delegation.observedAt, 2);
  reopened();
  observer.dispose();
});
