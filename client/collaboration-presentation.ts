import type { Collaboration, DelegationActivityRow, TeamworkActivityRow } from "../shared/collaboration.ts";

export type CollaborationKind = "delegation" | "teamwork";
export type CollaborationMark = "blocked" | "running" | "review" | "reconciling" | "pending" | "preparing" | "idle" | "done" | "failed";
type StagePresentation = { label: string; mark: CollaborationMark; terminal?: true };

const executionClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai", hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
});
const executionDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

// Match Paseo's live timer: seconds below an hour, whole minutes thereafter.
export function executionText(execution: TeamworkActivityRow["execution"], now: number) {
  if (!execution) return { text: "—", description: "执行时间未核实" };
  const { startedAt, elapsedMs } = execution;
  const date = executionDate.format(startedAt);
  const today = executionDate.format(now);
  const clock = executionClock.format(startedAt);
  const prefix = date === today ? "" : `${date.slice(date.slice(0, 4) === today.slice(0, 4) ? 5 : 0).replaceAll("-", "/")} `;
  const seconds = elapsedMs === undefined ? undefined : Math.floor(elapsedMs / 1000);
  let elapsed = "—";
  if (seconds !== undefined) {
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    elapsed = hours ? `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`
      : minutes ? `${minutes}m${seconds % 60 ? ` ${seconds % 60}s` : ""}` : `${seconds}s`;
  }
  const duration = elapsed === "—" ? "时长未核实" : `已执行 ${elapsed}`;
  return { text: `${prefix}${clock}·${elapsed}`, description: `北京时间 ${date} ${clock} 开始，${duration}` };
}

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
    : row.state === "needs_reconciliation" && !row.assignment && !row.member ? "批次待核对"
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

export function historyLabel(kind: CollaborationKind, value: Collaboration | undefined, history: boolean) {
  if (history) return "查看进行中";
  if (!value) return undefined;
  const view = value[kind];
  const count = kind === "teamwork"
    ? value.teamwork.counts.settled + value.teamwork.counts.settled_failed
    : value.delegation.counts.integrated + value.delegation.counts.retained;
  if (kind === "delegation" && value.delegation.historyMore !== undefined) {
    const history = value.delegation;
    if (history.historyMore || history.historyCoverage !== "complete")
      return "查看已结束";
    return count ? `查看已结束（${count}）` : undefined;
  }
  if (view.coverage !== "complete" || kind === "delegation" && view.more ||
      kind === "teamwork" && value.teamwork.historyCoverage !== "complete")
    return count || view.more ? "查看已结束" : undefined;
  return count ? `查看已结束（${count}）` : undefined;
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

export function collaborationPill(kind: CollaborationKind, value: Collaboration | undefined, stale: boolean, online: boolean,
  hadActivity = false, lastVerified?: Collaboration) {
  const current = kind === "delegation"
    ? activeSegments(delegationStages, value?.delegation.counts)
    : activeSegments(teamworkStages, value?.teamwork.counts);
  const uncertain = activityCoverage(kind, value) !== "complete" || stale || !online;
  if (!current.length || kind === "teamwork" && current.every(part => part.mark === "idle")) {
    if (!uncertain || !hadActivity) return null;
  }
  const remembered = lastVerified ?? (activityCoverage(kind, value) === "complete" ? value : undefined);
  const parts = uncertain ? kind === "delegation"
    ? activeSegments(delegationStages, remembered?.delegation.counts)
    : activeSegments(teamworkStages, remembered?.teamwork.counts) : current;
  return { parts, uncertain };
}

export function activityCoverage(kind: CollaborationKind, value?: Collaboration) {
  if (kind === "teamwork" && value?.teamwork.coverage !== "unavailable")
    return value?.teamwork.activeCoverage ?? "partial";
  if (kind === "delegation" && value?.delegation.more && value.delegation.coverage === "complete")
    return "partial";
  return value?.[kind].coverage ?? "unavailable";
}
