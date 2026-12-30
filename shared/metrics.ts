import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const metricIds = [
  "input", "output", "cachedInput", "cache", "compactions", "cost", "ttft", "tps",
  "planning", "inProgress", "completed", "cancelled", "working", "idle", "error", "ended",
] as const;
export type MetricId = typeof metricIds[number];
export const sessionMetricIds = [
  "input", "output", "cachedInput", "cache", "compactions", "cost", "ttft", "tps",
  "planning", "inProgress", "completed", "cancelled",
] as const satisfies readonly MetricId[];
export type SessionMetricId = typeof sessionMetricIds[number];

export const labels: Record<MetricId, string> = {
  input: "累计输入（含缓存）", output: "累计输出", cachedInput: "累计缓存输入", cache: "缓存命中", compactions: "已完成压缩",
  cost: "已结算费用", ttft: "首 token 耗时", tps: "流式输出速率",
  planning: "规划", inProgress: "进行", completed: "完成", cancelled: "取消",
  working: "执行", idle: "空闲", error: "出错", ended: "结束",
};

export const detailGroups = [
  { title: "本会话", ids: ["input", "output", "cachedInput", "cache", "compactions", "cost"] },
  { title: "最近流式请求样本", ids: ["ttft", "tps"] },
  { title: "Trellis 项目进度", ids: ["planning", "inProgress", "completed", "cancelled"] },
  { title: "Trellis 小队", ids: ["working", "idle", "error", "ended"] },
] as const satisfies readonly { title: string; ids: readonly MetricId[] }[];

const finite = z.number().finite().nonnegative();
const stamp = z.number().int().nonnegative();
export const moneySchema = z.object({
  currency: z.string().regex(/^(?:[A-Z]{3}|CRED)$/),
  amount: z.string().regex(/^(?:0|[1-9]\d{0,17})(?:\.\d{1,12})?$/),
});
const sources = z.enum(["codex", "cchp", "trellis", "teamwork", "fixture"]);
const unavailable = z.enum([
  "loading", "waiting", "no-records", "unsupported", "unlinked", "forbidden", "error", "rate-limited",
]);
const fields = {
  source: sources.optional(),
  sourceBinding: z.string().min(1).max(128).optional(),
  observedAt: stamp.optional(),
  sampleAt: stamp.optional(),
  requestId: z.string().min(1).max(256).optional(),
  basis: z.string().max(80).optional(),
  hasMoreBilling: z.literal(true).optional(),
  retryAt: stamp.optional(),
};
const metric = z.union([
  z.object({ ...fields, state: z.enum(["ready", "partial", "stale"]), value: z.union([finite, z.array(moneySchema).min(1).max(16)]) }),
  z.object({ ...fields, state: unavailable }),
]);
export type Metric = z.infer<typeof metric>;
export type MetricSource = z.infer<typeof sources>;
export type Unavailable = z.infer<typeof unavailable>;

function validateMetrics({ metrics }: { metrics: Partial<Record<MetricId, Metric>> }, ctx: z.RefinementCtx) {
  for (const id of metricIds) {
    const reading = metrics[id];
    if (!reading) continue;
    if ((reading.hasMoreBilling && id !== "cost") ||
        (reading.retryAt !== undefined && reading.state !== "rate-limited")) {
      ctx.addIssue({ code: "custom", path: ["metrics", id], message: "unexpected metric metadata" });
    }
    if (!("value" in reading)) continue;
    const value = reading.value;
    const correct = id === "cost" ? Array.isArray(value) : typeof value === "number" &&
      (id === "cache" ? value <= 100 :
        id === "ttft" || id === "tps" || Number.isSafeInteger(value));
    if (!correct) ctx.addIssue({ code: "custom", path: ["metrics", id, "value"], message: "unexpected metric value" });
  }
}
const snapshotFields = {
  metrics: z.record(z.enum(metricIds), metric),
  fixture: z.boolean(),
};
const legacySnapshotSchema = z.object(snapshotFields).superRefine(validateMetrics);
const activeTaskFields = {
  activeTaskTitle: z.string().min(1).max(512).nullable().optional(),
  activeTaskDirectory: z.string().min(1).nullable().optional(),
};
export const snapshotSchema = z.object({ ...snapshotFields, ...activeTaskFields }).superRefine(validateMetrics);
export type Snapshot = z.infer<typeof snapshotSchema>;
export const sessionSnapshotSchema = z.object({
  metrics: z.record(z.enum(sessionMetricIds), metric),
  fixture: z.boolean(),
  ...activeTaskFields,
}).superRefine(validateMetrics);
export type SessionSnapshot = z.infer<typeof sessionSnapshotSchema>;
export const targetSchema = z.object({
  workspaceId: z.string().min(1).max(128),
  agentId: z.string().min(1).max(128),
}).strict();
export type Target = z.infer<typeof targetSchema>;

export const insightsRpc = defineRpc({ name: "insights.snapshot", input: targetSchema, output: legacySnapshotSchema });
export const sessionInsightsRpc = defineRpc({
  name: "insights.snapshot.v2",
  input: targetSchema.extend({ expectedThreadId: z.string().min(1).max(128).nullable().optional() }),
  output: sessionSnapshotSchema,
});

export function sessionSnapshot(snapshot: Snapshot): SessionSnapshot {
  const metrics = Object.fromEntries(sessionMetricIds.map(id => [id, snapshot.metrics[id]])) as SessionSnapshot["metrics"];
  return { metrics, fixture: snapshot.fixture,
    ...(snapshot.activeTaskTitle !== undefined && { activeTaskTitle: snapshot.activeTaskTitle }),
    ...(snapshot.activeTaskDirectory !== undefined && { activeTaskDirectory: snapshot.activeTaskDirectory }) };
}

export function emptySnapshot(state: Unavailable): Snapshot {
  return { metrics: Object.fromEntries(metricIds.map(id => [id, { state }])) as Snapshot["metrics"], fixture: false };
}
