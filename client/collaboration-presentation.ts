import type { Collaboration, DelegationActivityRow, TeamworkActivityRow } from "../shared/collaboration.ts";

export type CollaborationKind = "delegation" | "teamwork";
type Mark = "blocked" | "running" | "review" | "reconciling" | "pending" | "preparing" | "idle" | "done" | "failed";
type StagePresentation = { label: string; mark: Mark; terminal?: true };

export const delegationStages: Record<DelegationActivityRow["stage"], StagePresentation> = {
  blocked: { label: "需处理", mark: "blocked" },
  running: { label: "执行中", mark: "running" },
  candidate: { label: "待验收", mark: "review" },
  reconciling: { label: "待核销", mark: "reconciling" },
  pending: { label: "等待接收", mark: "pending" },
  preparing: { label: "准备中", mark: "preparing" },
  integrated: { label: "已集成", mark: "done", terminal: true },
  retained: { label: "已保全", mark: "idle", terminal: true },
};

export const teamworkStages: Record<TeamworkActivityRow["state"], StagePresentation> = {
  needs_reconciliation: { label: "需恢复", mark: "blocked" },
  running: { label: "执行中", mark: "running" },
  awaiting_review: { label: "报告待审", mark: "review" },
  queued: { label: "排队", mark: "pending" },
  idle: { label: "空闲", mark: "idle" },
  settled: { label: "已结算", mark: "done", terminal: true },
  settled_failed: { label: "结算失败", mark: "failed", terminal: true },
};

function activeSegments<S extends string>(stages: Record<S, StagePresentation>, counts?: Record<S, number>) {
  if (!counts) return [];
  return (Object.keys(stages) as S[]).flatMap(stage => {
    const status = stages[stage];
    const count = counts[stage];
    return !status.terminal && count > 0 ? [{ ...status, count }] : [];
  });
}

export function collaborationPill(kind: CollaborationKind, value: Collaboration | undefined, stale: boolean, online: boolean) {
  const view = value?.[kind];
  if (online && !stale && !view) return null;
  const parts = kind === "delegation"
    ? activeSegments(delegationStages, value?.delegation.counts)
    : activeSegments(teamworkStages, value?.teamwork.counts);
  // Delegation counts come from the returned window; unseen attempts are not known to be terminal.
  const uncertain = !online || stale || view?.coverage !== "complete" ||
    (kind === "delegation" && view.more);
  return parts.length || uncertain ? { parts, uncertain } : null;
}
