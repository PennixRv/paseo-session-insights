import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { observeCollaboration } from "../client/collaboration-state.ts";
import { collaborationPill, delegationRowKey, selectedDelegationRow, teamworkPanelRows, teamworkRowText } from "../client/collaboration-presentation.ts";
import { createCollaborationReader } from "../server/collaboration.ts";
import { unavailableCollaboration } from "../shared/collaboration.ts";

const target = { agentId: "controller", workspaceId: "parent" };
const start = { root: "/project", serverId: "host", thread: "thread" };
const childId = "child-id";
const attempt = "1".repeat(32);
const digest = "2".repeat(64);

test("terminal states never keep either activity pill on the rail; a new run restores it", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = "complete";
  value.delegation.counts.integrated = 2;
  value.delegation.counts.retained = 1;
  value.teamwork.counts.settled = 8;
  value.teamwork.counts.settled_failed = 1;
  assert.equal(collaborationPill("delegation", value, false, true), null);
  assert.equal(collaborationPill("teamwork", value, false, true), null);
  assert.deepEqual(collaborationPill("teamwork", value, false, false), { parts: [], uncertain: true });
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

test("truncated history stays off the rail, but an incomplete observation stays visible", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = "complete";
  value.delegation.more = value.teamwork.more = true;
  value.teamwork.counts.settled = 128;
  assert.equal(collaborationPill("delegation", value, false, true), null);
  assert.equal(collaborationPill("teamwork", value, false, true), null);
  assert.deepEqual(collaborationPill("teamwork", undefined, false, true), { parts: [], uncertain: true });
  assert.deepEqual(collaborationPill("teamwork", undefined, true, true), { parts: [], uncertain: true });
  assert.deepEqual(collaborationPill("teamwork", undefined, false, false), { parts: [], uncertain: true });
  value.delegation.coverage = "partial";
  assert.deepEqual(collaborationPill("delegation", value, false, true), { parts: [], uncertain: true });
  value.teamwork.coverage = "partial";
  assert.deepEqual(collaborationPill("teamwork", value, false, true), { parts: [], uncertain: true });
});

test("offline and stale readings never advertise cached counts as live work", () => {
  const value = unavailableCollaboration(start.thread);
  value.delegation.coverage = value.teamwork.coverage = "complete";
  value.delegation.counts.running = 2;
  value.teamwork.counts.awaiting_review = 3;
  for (const kind of ["delegation", "teamwork"] as const) {
    assert.equal(collaborationPill(kind, value, false, true)?.parts.length, 1);
    assert.equal(collaborationPill(kind, value, true, true)?.parts.length, 1);
    assert.equal(collaborationPill(kind, value, true, true)?.uncertain, true);
    assert.equal(collaborationPill(kind, value, false, false)?.uncertain, true);
  }
});

test("Teamwork rows display only the name and lifecycle", () => {
  const row = { scope: "project", project: "project", channel: "review", generation: "1", revision: 1,
    batch: "review", assignment: "组件审查", member: "reviewer", state: "awaiting_review" } as const;
  assert.deepEqual(teamworkRowText(row), { title: "组件审查", status: "报告待审" });
  assert.deepEqual(teamworkRowText({ ...row, assignment: null, member: null, state: "settling" }),
    { title: "review", status: "结算中" });
  const settled = { ...row, state: "settled" } as const;
  const failed = { ...row, state: "settled_failed" } as const;
  assert.deepEqual(teamworkPanelRows([row, settled, failed], false), [row]);
  assert.deepEqual(teamworkPanelRows([row, settled, failed], true), [settled, failed]);
});

test("remount preserves only exact-binding activity counts until fresh settlement", async () => {
  const active = unavailableCollaboration(start.thread);
  active.teamwork.coverage = active.delegation.coverage = "complete";
  active.teamwork.counts.running = 2;
  active.delegation.counts.running = 1;
  const first = observeCollaboration(start.thread, async () => active, 5000, "same-target");
  const detach = first.attach();
  await first.refresh();
  detach();
  first.dispose(false);
  const complete = unavailableCollaboration(start.thread);
  complete.teamwork.coverage = complete.delegation.coverage = "complete";
  const reopened = observeCollaboration(start.thread, async () => complete, 5000, "same-target");
  const other = observeCollaboration(start.thread, async () => complete, 5000, "different-target");
  assert.equal(other.get().value, undefined);
  const cached = reopened.get();
  assert.equal(cached.refreshing, true);
  for (const kind of ["teamwork", "delegation"] as const) {
    assert.equal(cached.value?.[kind].rows.length, 0);
    assert.equal(collaborationPill(kind, cached.value, cached.stale, true, cached.refreshing)?.parts[0].mark, "running");
  }
  const close = reopened.attach();
  const fresh = await reopened.refresh();
  assert.equal(collaborationPill("teamwork", fresh.value, fresh.stale, true), null);
  assert.equal(collaborationPill("delegation", fresh.value, fresh.stale, true), null);
  close();
  reopened.dispose();
  other.dispose();
});
const delegation = {
  version: 2, owner: start.thread, serverId: start.serverId, controller: "parent-task", observedAt: 1, coverage: "complete", more: false,
  rows: [{ childId, task: "child", title: "工作包", attempt, stage: "candidate", agentId: "child-agent", workspaceId: "child-workspace",
    binding: digest, control: digest, serverId: start.serverId, reconciling: false,
    archived: false, archiveable: false, evidence: ".trellis/tasks/child" }],
};
function fakePaseo(getAttempt: () => string, status = "idle") {
  return { agents: { ref(id: string) {
    return { address: { serverId: "host", agentId: id },
      refresh: async () => ({ agent: {
        id, status, archivedAt: null, workspaceId: "child-workspace",
        labels: { "trellis.attempt": getAttempt(), "trellis.control": digest, "trellis.child": childId },
      } }) };
  } } } as unknown as PluginHandlerContext["paseo"];
}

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
