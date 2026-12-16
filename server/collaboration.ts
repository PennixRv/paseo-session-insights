import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  collaborationOutput, delegationSource, delegationSourceRow, emptyDelegationCounts,
  teamworkSource, unavailableCollaboration, type Collaboration, type DelegationActivityRow,
} from "../shared/collaboration.ts";
import type { Target } from "../shared/metrics.ts";

type Paseo = PluginHandlerContext["paseo"];
type Subject = { root: string; serverId: string; thread: string };
type Resolve = (paseo: Paseo, target: Target) => Promise<Subject | null>;
type Run = (args: string[], cwd: string, timeout: number) => Promise<unknown>;

function binding(subject: Subject | null) {
  return subject && JSON.stringify([subject.root, subject.serverId, subject.thread]);
}

async function delegation(value: unknown, subject: Subject, agents: Paseo["agents"]): Promise<Collaboration["delegation"]> {
  const view = delegationSource.parse(value);
  if (view.owner !== subject.thread || view.serverId !== subject.serverId || !view.controller && view.rows.length)
    throw new Error("Delegation ownership differs");
  const rows: DelegationActivityRow[] = [];
  const counts = emptyDelegationCounts();
  const seen = new Set<string>();
  const candidates: { candidate: DelegationActivityRow; agentId: string; workspaceId: string; control: string }[] = [];
  let coverage = view.coverage;
  for (const raw of view.rows) {
    const parsed = delegationSourceRow.safeParse(raw);
    if (!parsed.success) { coverage = "partial"; continue; }
    const { childId, binding, control, serverId, reconciling, ...row } = parsed.data;
    const rowKey = JSON.stringify([childId, binding, row.attempt]);
    if (seen.has(rowKey)) { coverage = "partial"; continue; }
    seen.add(rowKey);
    const stage = reconciling ? "reconciling" : row.stage;
    counts[stage]++;
    rows.push({ ...row, agentId: null, workspaceId: null, childId, binding, stage, conversation: null });
    if (serverId !== subject.serverId || !row.agentId || !row.workspaceId || !row.attempt || row.archived) continue;
    const candidate = rows[rows.length - 1];
    candidates.push({ candidate, agentId: row.agentId, workspaceId: row.workspaceId, control });
  }
  async function authorize() {
    for (let check = candidates.shift(); check; check = candidates.shift()) {
      const { candidate, agentId, workspaceId, control } = check;
      try {
        const handle = agents.ref(agentId);
        if (handle.address.serverId !== subject.serverId || handle.address.agentId !== agentId) continue;
        const observed = (await handle.refresh())?.agent;
        if (observed?.id !== agentId || observed.workspaceId !== workspaceId ||
            observed.labels?.["trellis.control"] !== control ||
            observed.labels["trellis.child"] !== candidate.childId ||
            observed.labels["trellis.attempt"] !== candidate.attempt) continue;
        candidate.archived = Boolean(observed.archivedAt);
        if (observed.status === "closed" && (candidate.stage === "running" || candidate.stage === "preparing" || candidate.stage === "pending")) {
          counts[candidate.stage]--;
          candidate.stage = "reconciling";
          counts.reconciling++;
        }
        if (!candidate.archived) candidate.conversation = {
          agentId, workspaceId, closed: observed.status === "closed",
        };
      } catch {
        coverage = "partial";
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, authorize));
  return { coverage, observedAt: view.observedAt, controller: view.controller, counts, rows, more: view.more };
}

export function createCollaborationReader(resolve: Resolve, run: Run, signal: AbortSignal) {
  const active = new WeakMap<Paseo, Map<string, Promise<Collaboration>>>();
  let delegationReaders = 0;
  let teamworkReaders = 0;
  return async (paseo: Paseo, target: Target, kind?: "delegation" | "teamwork", fresh = false,
    historyPage?: number, historyBatch?: string): Promise<Collaboration> => {
    let byTarget = active.get(paseo);
    if (!byTarget) { byTarget = new Map(); active.set(paseo, byTarget); }
    const key = JSON.stringify([target.workspaceId, target.agentId, kind, historyPage, historyBatch]);
    const existing = !fresh && byTarget.get(key);
    if (existing) return existing;
    if (signal.aborted) return unavailableCollaboration(null);
    const readDelegated = kind !== "teamwork" && delegationReaders < 4;
    const readTeam = kind !== "delegation" && teamworkReaders < 4;
    if (readDelegated) delegationReaders++;
    if (readTeam) teamworkReaders++;
    const pending = (async () => {
      const initial = await resolve(paseo, target);
      if (!initial || signal.aborted) return unavailableCollaboration(null);
      if (!readDelegated && !readTeam) return unavailableCollaboration(initial.thread);
      const readDelegation = () => run(["task", "delegation", "--thread", initial.thread, "--server-id", initial.serverId, "--activity"],
        initial.root, 4_000);
      const [delegated, team] = await Promise.allSettled([
        !readDelegated ? undefined : readDelegation().then(value => delegation(value, initial, paseo.agents)),
        !readTeam ? undefined : run(["teamwork", "activity", "--owner-session", initial.thread, "--view-version", "2",
          ...(historyPage === undefined ? [] : ["--history-page", String(historyPage)]),
          ...(historyBatch === undefined ? [] : ["--history-batch", historyBatch])], initial.root, 4_000).then(value => {
          const { version: _version, owner, ...projected } = teamworkSource.parse(value);
          if (owner !== initial.thread) throw new Error("Teamwork ownership differs");
          return projected;
        }),
      ]);
      if (signal.aborted) return unavailableCollaboration(initial.thread);
      const result = unavailableCollaboration(initial.thread);
      const final = await resolve(paseo, target).catch(() => undefined);
      if (signal.aborted || final === undefined) return result;
      if (binding(final) !== binding(initial)) return unavailableCollaboration(null);
      if (delegated.status === "fulfilled" && delegated.value) {
        // Recheck the controller even if its rows grant no conversation action.
        const verified = await readDelegation().then(value => delegationSource.parse(value)).catch(() => null);
        if (verified?.owner === initial.thread && verified.serverId === initial.serverId &&
            verified.controller === delegated.value.controller) {
          const rows = verified.rows.flatMap(raw => {
            const parsed = delegationSourceRow.safeParse(raw);
            return parsed.success ? [parsed.data] : [];
          });
          const stillBound = delegated.value.rows.every(row => !row.conversation || rows.some(latest =>
            latest.childId === row.childId && latest.binding === row.binding && latest.attempt === row.attempt &&
            latest.agentId === row.conversation?.agentId && latest.workspaceId === row.conversation.workspaceId &&
            latest.serverId === initial.serverId && !latest.archived));
          if (stillBound) result.delegation = delegated.value;
        } else if (verified?.owner === initial.thread && verified.serverId === initial.serverId) {
          result.delegation.controller = verified.controller;
          result.delegation.controllerVerified = true;
          if (verified.coverage === "complete" && verified.controller === null && !verified.rows.length)
            result.delegation.coverage = "complete";
        }
      }
      if (team.status === "fulfilled" && team.value) result.teamwork = team.value;
      return collaborationOutput.parse(result);
    })().finally(() => {
      if (readDelegated) delegationReaders--;
      if (readTeam) teamworkReaders--;
      if (!fresh) byTarget.delete(key);
    });
    if (!fresh) byTarget.set(key, pending);
    return pending;
  };
}
