import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { emptySnapshot, insightsRpc, sessionInsightsRpc, sessionSnapshot, type Target } from "./shared/metrics.ts";
import { createLifecycleCchpReader, createLifecycleLocalReader } from "./server/lifecycle-cchp.ts";
import { readCodex } from "./server/codex.ts";
import { fixtureSnapshot } from "./server/fixture.ts";
import { createSnapshotHandler } from "./server/snapshot.ts";
import { readCurrentTask, readProgress, readTeamwork, runTrellis } from "./server/workflow.ts";
import { createAccountReader } from "./server/sub2api.ts";
import { accountRpc, type AccountSnapshot } from "./shared/account.ts";
import { delegationRead } from "./shared/delegation.ts";
import { readDelegation } from "./server/delegation.ts";
import { collaborationRpc } from "./shared/collaboration.ts";
import { createCollaborationReader } from "./server/collaboration.ts";
import { createCopilotReader } from "./server/copilot.ts";
import { copilotRpc, type CopilotReading } from "./shared/copilot.ts";

export default function contribute(server: PluginServerContext) {
  const fixture = process.env.PASEO_SESSION_INSIGHTS_FIXTURE === "1";
  const workflow = process.env.PASEO_SESSION_INSIGHTS_WORKFLOW;
  const readCchp = createLifecycleCchpReader();
  const readLocal = createLifecycleLocalReader();
  const lifetime = new AbortController();
  const readAccount = createAccountReader();
  const readCopilot = createCopilotReader(lifetime.signal);
  server.handle(copilotRpc, (): CopilotReading | Promise<CopilotReading> => fixture ? {
    state: "enabled", quota: { used: 10_542, limit: 40_000, percent: 26.355, unlimited: false,
      resetAt: Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 1) },
    usage: { input: 18_420_000, output: 640_000, requests: 1284, cache: 92.60 },
  } : readCopilot());
  const fixtureBinding = "a".repeat(64);
  server.handle(accountRpc, ({ statusOnly }): AccountSnapshot | Promise<AccountSnapshot> => fixture && !statusOnly ? {
    state: "enabled", binding: fixtureBinding, plan: "Pro 100",
    quota: { state: "ready", data: { window: { used: 42.37, resetAt: Math.floor(Date.now() / 1000) + 86400 },
      cards: { count: 2, earliest: "2026-12-08T10:16:00+08:00", incomplete: false } } },
    subscription: { state: "ready", data: "2026-12-18T10:16:00+08:00" },
    today: { state: "ready", data: { tokens: 8_200_000, cost: 2.34, requests: 128, cache: 96.4 } },
    week: { state: "ready", data: { tokens: 45_600_000, cost: 18.7, requests: 830, cache: 94.21 } },
    month: { state: "ready", data: { tokens: 236_500_000, requests: 3_245, cache: 93.87 } },
  } : fixture ? { state: "available", binding: fixtureBinding } : readAccount(lifetime.signal, statusOnly));
  const progress = new Map<string, { expires: number; read: ReturnType<typeof readProgress> }>();
  const run = (args: string[], cwd: string, timeout: number, signal = lifetime.signal) =>
    runTrellis(args, cwd, timeout, AbortSignal.any([lifetime.signal, signal]));
  async function delegateTarget(paseo: PluginHandlerContext["paseo"], target: { agentId: string; workspaceId: string }) {
    const handle = paseo.agents.ref(target.agentId);
    const state = await handle.refresh();
    const agent = state?.agent;
    if (!agent || agent.id !== target.agentId || agent.workspaceId !== target.workspaceId
        || agent.provider !== "codex" || agent.archivedAt || agent.status === "closed") return null;
    const root = state.project?.checkout.worktreeRoot ?? state.project?.checkout.mainRepoRoot ?? state.project?.checkout.cwd;
    const thread = agent.runtimeInfo?.sessionId;
    const { serverId } = handle.address;
    if (!root || !thread || !serverId || agent.cwd !== root) return null;
    return { root, serverId, thread };
  }
  server.handle(delegationRead, async (target, { paseo }) => {
    const scope = await delegateTarget(paseo, target);
    if (!scope) return { version: 1 as const, rows: [] };
    return readDelegation(await run(["task", "delegation", "--thread", scope.thread, "--server-id", scope.serverId],
      scope.root, 4000), scope.serverId, paseo.agents);
  });
  const readCollaboration = createCollaborationReader(delegateTarget, run, lifetime.signal);
  server.handle(collaborationRpc, ({ kind, fresh, historyPage, historyBatch, ...target }, { paseo }) =>
    readCollaboration(paseo, target, kind, fresh, historyPage, historyBatch));
  function projectProgress(root: string) {
    const existing = progress.get(root);
    const now = Date.now();
    if (existing && existing.expires > now) return existing.read;
    for (const [path, value] of progress) if (value.expires <= now) progress.delete(path);
    if (progress.size >= 128) return Promise.resolve({});
    const read = readProgress(root, run);
    progress.set(root, { expires: now + 60_000, read });
    return read;
  }
  const handler = createSnapshotHandler(async (subject, includeTeamwork, requestSignal) => {
    if (fixture) return fixtureSnapshot(Date.now());
    const signal = AbortSignal.any([lifetime.signal, requestSignal]);
    const runForRead: typeof run = (args, cwd, timeout) => runTrellis(args, cwd, timeout, signal);
    const snapshot = emptySnapshot("unsupported");
    if (!subject.threadId) {
      for (const id of ["input", "output", "cachedInput", "cache", "compactions", "cost", "ttft", "tps", "working", "idle", "error", "ended"] as const) {
        snapshot.metrics[id] = { state: "waiting" };
      }
    }
    const gateway = readCchp(subject.threadId, signal);
    const local = await readLocal(signal);
    const codexHome = process.env.PASEO_SESSION_INSIGHTS_CODEX_HOME ?? local?.codexHome;
    const readWorkflow = workflow === undefined ? Boolean(local) : workflow === "1";
    const [activeTask, ...results] = await Promise.all([
      !includeTeamwork && readWorkflow && subject.workspaceRoot && subject.threadId
        ? readCurrentTask(subject.workspaceRoot, subject.threadId, signal) : undefined,
      codexHome && readCodex(codexHome, subject.threadId, signal),
      gateway,
      readWorkflow && subject.workspaceRoot && projectProgress(subject.workspaceRoot),
      includeTeamwork && readWorkflow && subject.workspaceRoot && readTeamwork(subject.workspaceRoot, subject.threadId, runForRead),
    ]);
    if (activeTask) Object.assign(snapshot, activeTask);
    for (const projection of results) if (projection) Object.assign(snapshot.metrics, projection);
    return snapshot;
  });
  const resolveSubject = async (paseo: PluginHandlerContext["paseo"], { workspaceId, agentId }: Target) => {
    const handle = paseo.agents.ref(agentId);
    const value = await handle.refresh();
    if (!value || value.agent.id !== agentId || value.agent.workspaceId !== workspaceId ||
      value.agent.provider !== "codex" || value.agent.archivedAt ||
      (value.agent.status === "closed" && !value.agent.runtimeInfo?.sessionId)) return null;
    const { serverId } = handle.address;
    if (!serverId) return null;
    return {
      serverId, workspaceId, agentId,
      threadId: value.agent.runtimeInfo?.sessionId ?? null,
      workspaceRoot: value.project?.checkout.worktreeRoot ?? value.project?.checkout.mainRepoRoot ??
        value.project?.checkout.cwd ?? null,
    };
  };
  server.handle(insightsRpc, (target, { paseo }) => handler.read(target, selected => resolveSubject(paseo, selected), paseo));
  server.handle(sessionInsightsRpc, async ({ expectedThreadId, ...target }, { paseo }) =>
    sessionSnapshot(await handler.read(target, selected => resolveSubject(paseo, selected), paseo, false, expectedThreadId)));
  return () => {
    lifetime.abort();
    handler.stop();
    progress.clear();
  };
}
