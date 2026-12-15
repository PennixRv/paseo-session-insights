import type { Collaboration, DelegationActivityRow, TeamworkActivityRow } from "../shared/collaboration.ts";

export type CollaborationKind = "delegation" | "teamwork";
export type CollaborationMark = "blocked" | "running" | "review" | "reconciling" | "pending" | "preparing" | "idle" | "done" | "failed";
type StagePresentation = { label: string; mark: CollaborationMark; terminal?: true };

export function delegationRowKey(row: DelegationActivityRow) {
  return JSON.stringify([row.childId, row.binding, row.attempt]);
}

export function selectedDelegationRow(
  view: Collaboration["delegation"] | undefined,
  selection: { key: string; controller: string | null } | undefined,
) {
  if (!selection || !view || selection.controller !== view.controller) return undefined;
  return view.rows.find(row => delegationRowKey(row) === selection.key);
}

// Like the native Subagents track, show what needs attention before working and waiting.
export const delegationStages: Record<DelegationActivityRow["stage"], StagePresentation> = {
  blocked: { label: "需处理", mark: "blocked" },
  candidate: { label: "待验收", mark: "review" },
  reconciling: { label: "待核销", mark: "reconciling" },
  running: { label: "执行中", mark: "running" },
  pending: { label: "等待接收", mark: "pending" },
  preparing: { label: "准备中", mark: "preparing" },
  integrated: { label: "已集成", mark: "done", terminal: true },
  retained: { label: "已保全", mark: "idle", terminal: true },
};

export const teamworkStages: Record<TeamworkActivityRow["state"], StagePresentation> = {
  needs_reconciliation: { label: "待核销", mark: "blocked" },
  awaiting_review: { label: "报告待审", mark: "review" },
  running: { label: "执行中", mark: "running" },
  settling: { label: "结算中", mark: "reconciling" },
  queued: { label: "排队", mark: "pending" },
  idle: { label: "空闲", mark: "idle" },
  settled: { label: "已结算", mark: "done", terminal: true },
  settled_failed: { label: "结算失败", mark: "failed", terminal: true },
};

export function teamworkRowText(row: TeamworkActivityRow, neighbors: readonly TeamworkActivityRow[] = []) {
  const titleOf = (value: TeamworkActivityRow) => value.assignment ?? value.member ?? value.batch ?? value.channel;
  const title = titleOf(row);
  const duplicate = neighbors.filter(other => titleOf(other) === title).length > 1;
  const report = row.report === "missing" ? "未交报告" : row.report === "invalid" ? "报告不合格" : undefined;
  const reason = row.failure === "policy" ? "提供方拒绝" : row.failure === "rate_limit" ? "提供方限流"
    : row.failure === "unavailable" ? "提供方暂不可用" : row.failure === "permission" ? "权限受限" : undefined;
  return {
    title: duplicate ? `${title} · ${row.batch ?? row.channel}` : title,
    status: [teamworkStages[row.state].label, report, reason].filter(Boolean).join(" · "),
  };
}

export function teamworkPanelRows(rows: readonly TeamworkActivityRow[], history: boolean) {
  return rows.filter(row => Boolean(teamworkStages[row.state].terminal) === history);
}

function activeSegments<S extends string>(stages: Record<S, StagePresentation>, counts?: Record<S, number>) {
  if (!counts) return [];
  return (Object.keys(stages) as S[]).flatMap(stage => {
    const status = stages[stage];
    const count = counts[stage];
    return !status.terminal && count > 0 ? [{ ...status, count }] : [];
  });
}

export function collaborationPill(kind: CollaborationKind, value: Collaboration | undefined, stale: boolean, online: boolean, refreshing = false) {
  const view = value?.[kind];
  if (!view) return { parts: [], uncertain: true };
  const parts = kind === "delegation"
    ? activeSegments(delegationStages, value?.delegation.counts)
    : activeSegments(teamworkStages, value?.teamwork.counts);
  // Both producers include the active inventory before limiting the history shown in the panel.
  const uncertain = view.coverage !== "complete";
  if (!parts.length && !uncertain && !stale && online && !refreshing) return null;
  return { parts, uncertain: uncertain || stale || !online || refreshing };
}
