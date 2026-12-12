import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { emptySnapshot, insightsRpc } from "./shared/metrics.ts";
import { createLifecycleCchpReader, createLifecycleLocalReader } from "./server/lifecycle-cchp.ts";
import { readCodex } from "./server/codex.ts";
import { fixtureSnapshot } from "./server/fixture.ts";
import { createSnapshotHandler } from "./server/snapshot.ts";
import { readProgress, readTeamwork, runTrellis } from "./server/workflow.ts";
import { createAccountReader } from "./server/cpa.ts";
import { accountRpc, type AccountSnapshot } from "./shared/account.ts";
import { delegationArchive, delegationProjection, delegationRead } from "./shared/delegation.ts";

export default function contribute(server: PluginServerContext) {
  const fixture = process.env.PASEO_SESSION_INSIGHTS_FIXTURE === "1";
  const workflow = process.env.PASEO_SESSION_INSIGHTS_WORKFLOW;
  const readCchp = createLifecycleCchpReader();
  const readLocal = createLifecycleLocalReader();
  const lifetime = new AbortController();
  const readAccount = createAccountReader();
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
  const run: Parameters<typeof readProgress>[1] = (args, cwd, timeout) => runTrellis(args, cwd, timeout, lifetime.signal);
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
    return { root, args: ["task", "delegation", "--thread", thread, "--server-id", serverId] };
  }
  server.handle(delegationRead, async (target, { paseo }) => {
    const scope = await delegateTarget(paseo, target);
    if (!scope) return { version: 1 as const, rows: [] };
    return delegationProjection.parse(await run(scope.args, scope.root, 4000));
  });
  server.handle(delegationArchive, async (target, { paseo }) => {
    // Paseo requires daemon.manage for plugin RPC; Trellis owns the exact
    // attempt and locks archive against concurrent rebind/reuse.
    const scope = await delegateTarget(paseo, target);
    if (!scope) throw new Error("委派主控已变更");
    const output = await run([...scope.args, "--task", target.task, "--archive", target.attempt], scope.root, 126_000);
    if (!output || typeof output !== "object" || !("archived" in output) || output.archived !== true) {
      throw new Error("归档结果尚未确认");
    }
    return { version: 1, archived: true } as const;
  });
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
  const handler = createSnapshotHandler(async subject => {
    if (fixture) return fixtureSnapshot(Date.now());
    const snapshot = emptySnapshot("unsupported");
    if (!subject.threadId) {
      for (const id of ["input", "output", "cachedInput", "cache", "compactions", "cost", "ttft", "tps", "working", "idle", "error", "ended"] as const) {
        snapshot.metrics[id] = { state: "waiting" };
      }
    }
    const gateway = readCchp(subject.threadId, lifetime.signal);
    const local = await readLocal(lifetime.signal);
    const codexHome = process.env.PASEO_SESSION_INSIGHTS_CODEX_HOME ?? local?.codexHome;
    const readWorkflow = workflow === undefined ? Boolean(local) : workflow === "1";
    const results = await Promise.all([
      codexHome && readCodex(codexHome, subject.threadId, lifetime.signal),
      gateway,
      readWorkflow && subject.workspaceRoot && projectProgress(subject.workspaceRoot),
      readWorkflow && subject.workspaceRoot && readTeamwork(subject.workspaceRoot, subject.threadId, run),
    ]);
    for (const projection of results) if (projection) Object.assign(snapshot.metrics, projection);
    return snapshot;
  });
  server.handle(insightsRpc, (target, { paseo }) => handler.read(target, async ({ workspaceId, agentId }) => {
    const handle = paseo.agents.ref(agentId);
    const value = await handle.refresh();
    if (!value || value.agent.id !== agentId || value.agent.workspaceId !== workspaceId ||
      value.agent.provider !== "codex" || value.agent.archivedAt || value.agent.status === "closed") return null;
    const { serverId } = handle.address;
    if (!serverId) return null;
    return {
      serverId, workspaceId, agentId,
      threadId: value.agent.runtimeInfo?.sessionId ?? null,
      workspaceRoot: value.project?.checkout.worktreeRoot ?? value.project?.checkout.mainRepoRoot ??
        value.project?.checkout.cwd ?? null,
    };
  }, paseo));
  return () => {
    lifetime.abort();
    handler.stop();
    progress.clear();
  };
}
