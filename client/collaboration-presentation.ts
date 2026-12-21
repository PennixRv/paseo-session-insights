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
  blocked: { label: "协作待处理", mark: "blocked" },
  candidate: { label: "结果待验收", mark: "review" },
  reconciling: { label: "资源待核销", mark: "reconciling" },
  running: { label: "协作执行中", mark: "running" },
  pending: { label: "等待接收中", mark: "pending" },
  preparing: { label: "协作准备中", mark: "preparing" },
  integrated: { label: "结果已集成", mark: "done", terminal: true },
  retained: { label: "现场已保全", mark: "idle", terminal: true },
};

export const teamworkStages: Record<TeamworkActivityRow["state"], StagePresentation> = {
  needs_reconciliation: { label: "队员待恢复", mark: "blocked" },
  awaiting_review: { label: "报告待验收", mark: "review" },
  running: { label: "队员执行中", mark: "running" },
  settling: { label: "批次结算中", mark: "reconciling" },
  queued: { label: "队员排队中", mark: "pending" },
  idle: { label: "队员空闲中", mark: "idle" },
  settled: { label: "工作已结算", mark: "done", terminal: true },
  settled_failed: { label: "工作未通过", mark: "failed", terminal: true },
};

export function teamworkRowText(row: TeamworkActivityRow, neighbors: readonly TeamworkActivityRow[] = []) {
  const titleOf = (value: TeamworkActivityRow) => value.assignment ?? value.member ?? value.batch ?? value.channel;
  const title = titleOf(row);
  const peers = neighbors.filter(other => titleOf(other) === title);
  const suffixes = (value: TeamworkActivityRow) =>
    [value.batch ?? value.channel,
      `${value.channel} / ${value.batch ?? value.member ?? value.channel}`,
      `${value.scope} / ${value.project} / ${value.channel} / ${value.batch ?? value.member ?? value.channel}`,
      `${value.scope} / ${value.project} / ${value.channel} / ${value.generation} / ${value.batch ?? ""} / ${value.assignment ?? ""} / ${value.member ?? ""}`];
  const suffix = peers.length > 1
    ? suffixes(row).find((label, index) => peers.filter(peer => suffixes(peer)[index] === label).length === 1)
    : undefined;
  const report = row.report === "missing" ? "未交报告" : row.report === "invalid" ? "报告不合格" : undefined;
  const reason = row.failure === "policy" ? "提供方拒绝" : row.failure === "rate_limit" ? "提供方限流"
    : row.failure === "unavailable" ? "提供方暂不可用" : row.failure === "permission" ? "权限受限"
    : row.failure === "transport" ? "连接中断" : row.failure === "capacity" ? "容量不足"
    : row.failure === "unknown" ? "原因未核实" : undefined;
  const lifecycle = row.state === "awaiting_review"
    ? row.report === "awaiting_review" ? "报告待验收" : "报告处理中"
    : row.report === "accepted" ? "报告已接受"
    : row.state === "settled_failed" && row.termination === "execution_budget_elapsed" ? "执行超时"
    : row.state === "settled_failed" && row.report === "invalid" ? "报告不合格"
    : teamworkStages[row.state].label;
  const details = [report === lifecycle ? undefined : report, reason, row.resumedFrom ? `续接自 ${row.resumedFrom.batch} / ${row.resumedFrom.attempt}` : undefined]
    .filter(Boolean).join(" · ");
  return {
    title: suffix ? `${title} · ${suffix}` : title,
    lifecycle,
    details,
    status: [lifecycle, details].filter(Boolean).join(" · "),
  };
}

export function teamworkDisplayTitles(rows: readonly TeamworkActivityRow[]) {
  const groups = new Map<string, TeamworkActivityRow[]>();
  for (const row of rows) {
    const title = teamworkRowText(row).title;
    const group = groups.get(title);
    if (group) group.push(row);
    else groups.set(title, [row]);
  }
  return new Map([...groups].flatMap(([title, group]) => group.map((row, index) =>
    [row, { title, ordinal: group.length > 1 ? String(index + 1) : undefined,
      detail: teamworkRowText(row, group).title }] as const)));
}

export function teamworkPanelRows(rows: readonly TeamworkActivityRow[], history: boolean) {
  return rows.filter(row => Boolean(teamworkStages[row.state].terminal) === history);
}

export function newTeamworkFailures(rows: readonly TeamworkActivityRow[], since: number, complete: boolean,
  seen: Set<string>) {
  return rows.filter(row => {
    if (row.state !== "settled_failed" || !row.attempt || (row.endedAt === undefined && !complete)) return false;
    const key = JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.attempt]);
    const fresh = !seen.has(key) && (row.endedAt === undefined || row.endedAt >= since);
    seen.add(key);
    return fresh;
  });
}

function activeSegments<S extends string>(stages: Record<S, StagePresentation>, counts?: Record<S, number>) {
  if (!counts) return [];
  return (Object.keys(stages) as S[]).flatMap(stage => {
    const status = stages[stage];
    const count = counts[stage];
    return !status.terminal && count > 0 ? [{ ...status, count }] : [];
  });
}

export function lastVerifiedActivity(kind: CollaborationKind, value?: Collaboration) {
  const at = value?.[kind].observedAt;
  if (at === undefined || activityCoverage(kind, value) !== "complete") return undefined;
  const parts = kind === "delegation"
    ? activeSegments(delegationStages, value?.delegation.counts)
    : activeSegments(teamworkStages, value?.teamwork.counts);
  return { at, text: parts.map(part => `${part.label} ${part.count}`).join(" · ") || "没有未结活动" };
}

export function collaborationPill(kind: CollaborationKind, value: Collaboration | undefined, stale: boolean, online: boolean, _refreshing = false) {
  const view = value?.[kind];
  if (!view) return null;
  const parts = kind === "delegation"
    ? activeSegments(delegationStages, value?.delegation.counts)
    : activeSegments(teamworkStages, value?.teamwork.counts);
  const uncertain = activityCoverage(kind, value) !== "complete" || stale || !online;
  if (!parts.length || kind === "teamwork" && parts.every(part => part.mark === "idle")) return null;
  return { parts: uncertain ? [] : parts, uncertain };
}

export function activityCoverage(kind: CollaborationKind, value?: Collaboration) {
  if (kind === "teamwork" && value?.teamwork.coverage !== "unavailable")
    return value?.teamwork.activeCoverage ?? "partial";
  return value?.[kind].coverage ?? "unavailable";
}
