import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  collaborationOutput, delegationSource, delegationSourceRow, emptyDelegationCounts,
  teamworkEnvelope, teamworkRow, teamworkSource, unavailableCollaboration, type Collaboration, type DelegationActivityRow,
} from "../shared/collaboration.ts";
import type { Target } from "../shared/metrics.ts";

type Paseo = PluginHandlerContext["paseo"];
type Subject = { root: string; serverId: string; thread: string };
type Resolve = (paseo: Paseo, target: Target) => Promise<Subject | null>;
type Run = (args: string[], cwd: string, timeout: number, signal?: AbortSignal) => Promise<unknown>;

function binding(subject: Subject | null) {
  return subject && JSON.stringify([subject.root, subject.serverId, subject.thread]);
}

function teamwork(value: unknown, subject: Subject): Collaboration["teamwork"] {
  const { version, owner, ...view } = teamworkEnvelope.parse(value);
  if (owner !== subject.thread) throw new Error("Teamwork ownership differs");
  const rows = (items: unknown[], key: "activeCoverage" | "historyCoverage") => items.flatMap(item => {
    const parsed = teamworkRow.safeParse(item);
    if (parsed.success) return [parsed.data];
    view.coverage = view[key] = "partial";
    return [];
  });
  const counts = teamworkSource.shape.counts.safeParse(view.counts);
  if (!counts.success) view.coverage = view.activeCoverage = view.historyCoverage = "partial";
  const known = unavailableCollaboration(owner).teamwork.counts;
  for (const key of Object.keys(known) as (keyof typeof known)[]) known[key] = view.counts[key] ?? 0;
  const { history, ...base } = view;
  const active = rows(view.rows, "activeCoverage");
  const past = history && rows(history, "historyCoverage");
  return { ...base, coverage: view.coverage, activeCoverage: view.activeCoverage,
    historyCoverage: view.historyCoverage, counts: known, rows: active, history: past };
}

async function delegation(value: unknown, subject: Subject, agents: Paseo["agents"],
  signal?: AbortSignal, historyPage?: number): Promise<Collaboration["delegation"]> {
  const view = delegationSource.parse(value);
  if (view.owner !== subject.thread || view.serverId !== subject.serverId || !view.controller && view.rows.length ||
      historyPage !== undefined && view.historyPage !== historyPage)
    throw new Error("Delegation ownership differs");
  const rows: DelegationActivityRow[] = [];
  const counts = emptyDelegationCounts();
  const seen = new Set<string>();
  const candidates: { candidate: DelegationActivityRow; agentId: string; workspaceId: string; control: string; executionTurnId?: string }[] = [];
  let coverage = historyPage === undefined ? view.activeCoverage ?? view.coverage : view.historyCoverage ?? view.coverage;
  function changeStage(candidate: DelegationActivityRow, stage: DelegationActivityRow["stage"]) {
    counts[candidate.stage]--;
    candidate.stage = stage;
    counts[stage]++;
  }
  for (const raw of view.rows) {
    const parsed = delegationSourceRow.safeParse(raw);
    if (!parsed.success) { coverage = "partial"; continue; }
    const { childId, binding, control, serverId, reconciling, executionTurnId, ...row } = parsed.data;
    const rowKey = JSON.stringify([childId, binding, row.attempt]);
    if (seen.has(rowKey)) { coverage = "partial"; continue; }
    seen.add(rowKey);
    const stage = reconciling ? "reconciling" : row.stage;
    counts[stage]++;
    rows.push({ ...row, agentId: null, workspaceId: null, childId, binding, stage, conversation: null });
    const candidate = rows[rows.length - 1];
    if (serverId !== subject.serverId || !row.agentId || !row.workspaceId || !row.attempt || row.archived) {
      if (candidate.stage === "running") {
        changeStage(candidate, "blocked");
        coverage = "partial";
      }
      continue;
    }
    candidates.push({ candidate, agentId: row.agentId, workspaceId: row.workspaceId, control, executionTurnId });
  }
  async function authorize() {
    for (let check = candidates.shift(); check; check = candidates.shift()) {
      if (signal?.aborted) throw Error("collaboration read stopped");
      const { candidate, agentId, workspaceId, control } = check;
      const executionUnverified = () => {
        if (candidate.stage === "running") changeStage(candidate, "blocked");
        coverage = "partial";
      };
      try {
        const handle = agents.ref(agentId);
        if (handle.address.serverId !== subject.serverId || handle.address.agentId !== agentId) {
          executionUnverified(); continue;
        }
        const observed = (await handle.refresh())?.agent;
        if (observed?.id !== agentId || observed.workspaceId !== workspaceId ||
            observed.labels?.["trellis.control"] !== control ||
            observed.labels["trellis.child"] !== candidate.childId ||
            observed.labels["trellis.attempt"] !== candidate.attempt) {
          executionUnverified(); continue;
        }
        candidate.archived = Boolean(observed.archivedAt);
        const turn = observed.activeTurn;
        if (candidate.stage === "running" && observed.status === "running" && !candidate.archived &&
            check.executionTurnId && turn?.turnId === check.executionTurnId && turn.startedAt) {
          const startedAt = Date.parse(turn.startedAt);
          const now = Date.now();
          if (startedAt > 0 && startedAt <= now) candidate.execution = { startedAt, elapsedMs: now - startedAt };
        }
        if (observed.status === "closed" && (candidate.stage === "running" || candidate.stage === "preparing" || candidate.stage === "pending")) {
          changeStage(candidate, "reconciling");
        } else if (candidate.stage === "running" &&
            (candidate.archived || observed.status !== "running" || turn?.turnId !== check.executionTurnId || !check.executionTurnId)) {
          changeStage(candidate, "blocked");
        }
        if (!candidate.archived) candidate.conversation = {
          agentId, workspaceId, closed: observed.status === "closed",
        };
      } catch {
        executionUnverified();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, authorize));
  return { coverage, observedAt: view.observedAt, controller: view.controller, counts, rows,
    more: historyPage === undefined ? view.currentMore ?? view.more : view.historyMore ?? view.more,
    historyCoverage: view.historyCoverage, historyMore: view.historyMore };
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
    if (!readDelegated && !readTeam) throw Error("collaboration read capacity reached");
    if (readDelegated) delegationReaders++;
    if (readTeam) teamworkReaders++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 60_000);
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(Error("collaboration read stopped")), { once: true });
    });
    const read = (async () => {
      const initial = await resolve(paseo, target);
      if (!initial || controller.signal.aborted) return unavailableCollaboration(null);
      const readDelegation = () => run(["task", "delegation", "--thread", initial.thread, "--server-id", initial.serverId, "--activity",
        ...(historyPage === undefined ? [] : ["--history-page", String(historyPage)])],
        initial.root, 4_000, controller.signal);
      const [delegated, team] = await Promise.allSettled([
        !readDelegated ? undefined : readDelegation().then(async value => ({
          source: delegationSource.parse(value), projection: await delegation(value, initial, paseo.agents, controller.signal, historyPage),
        })),
        !readTeam ? undefined : run(["teamwork", "activity", "--owner-session", initial.thread, "--view-version", "2",
          ...(historyPage === undefined ? [] : ["--history-page", String(historyPage)]),
          ...(historyBatch === undefined ? [] : ["--history-batch", historyBatch])], initial.root, 4_000, controller.signal).then(value => teamwork(value, initial)),
      ]);
      if (controller.signal.aborted) return unavailableCollaboration(initial.thread);
      const result = unavailableCollaboration(initial.thread);
      if (delegated.status === "fulfilled" && delegated.value) {
        const { source, projection } = delegated.value;
        // Recheck the controller even if its rows grant no conversation action.
        const verified = await readDelegation().then(value => delegationSource.parse(value)).catch(() => null);
        if (verified?.owner === initial.thread && verified.serverId === initial.serverId &&
            verified.controller === projection.controller) {
          if (verified.coverage === source.coverage && verified.more === source.more &&
              verified.activeCoverage === source.activeCoverage && verified.historyCoverage === source.historyCoverage &&
              verified.currentMore === source.currentMore && verified.historyMore === source.historyMore &&
              verified.historyPage === source.historyPage &&
              JSON.stringify(verified.rows) === JSON.stringify(source.rows))
            result.delegation = await delegation(verified, initial, paseo.agents, controller.signal, historyPage);
          else {
            result.delegation.controller = verified.controller;
            result.delegation.coverage = "partial";
            result.delegation.controllerVerified = true;
          }
        } else if (verified?.owner === initial.thread && verified.serverId === initial.serverId) {
          result.delegation.controller = verified.controller;
          result.delegation.controllerVerified = true;
          if (verified.coverage === "complete" && verified.controller === null && !verified.rows.length)
            result.delegation.coverage = "complete";
        }
      }
      if (team.status === "fulfilled" && team.value) result.teamwork = team.value;
      if (controller.signal.aborted) throw Error("collaboration read stopped");
      const final = await resolve(paseo, target).catch(() => undefined);
      if (controller.signal.aborted || final === undefined) return unavailableCollaboration(initial.thread);
      if (binding(final) !== binding(initial)) return unavailableCollaboration(null);
      return collaborationOutput.parse(result);
    })();
    const pending = Promise.race([read, aborted]).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (readDelegated) delegationReaders--;
      if (readTeam) teamworkReaders--;
      if (!fresh) byTarget.delete(key);
    });
    if (!fresh) byTarget.set(key, pending);
    return pending;
  };
}
