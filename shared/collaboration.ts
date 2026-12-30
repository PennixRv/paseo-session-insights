import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { delegationRow } from "./delegation.ts";
import { targetSchema } from "./metrics.ts";

const id = z.string().min(1).max(128);
const stamp = z.number().int().nonnegative();
const execution = z.object({
  startedAt: stamp.positive().max(8_640_000_000_000_000),
  elapsedMs: stamp.optional(),
}).strict().optional();
const coverage = z.enum(["complete", "partial", "unavailable"]);
export const teamworkStates = ["queued", "running", "idle", "awaiting_review", "settling",
  "needs_reconciliation", "settled", "settled_failed"] as const;
export const delegationStates = ["preparing", "pending", "running", "blocked", "candidate",
  "reconciling", "integrated", "retained"] as const;
const teamworkCounts = z.record(z.enum(teamworkStates), stamp);
const delegationCounts = z.record(z.enum(delegationStates), stamp);
const binding = z.string().regex(/^(?:sha256:)?[a-f0-9]{64}$/);
export const teamworkRow = z.object({
    scope: z.enum(["project", "global"]), project: z.string().min(1).max(512), channel: id,
    revision: stamp, generation: id, batch: id.nullable(), member: id.nullable(), assignment: id.nullable(),
    state: z.enum(teamworkStates),
    attempt: id.optional(),
    codexSessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/).optional(),
    resumedFrom: z.object({ batch: id, attempt: id }).strict().optional(),
    report: z.enum(["missing", "invalid", "awaiting_review", "accepted", "unknown"]).optional(),
    capacityRetired: z.literal(true).optional(),
    failure: z.enum(["capacity", "transport", "rate_limit", "unavailable", "policy", "permission", "unknown"]).optional(),
    termination: z.literal("execution_budget_elapsed").optional(),
    endedAt: stamp.optional(),
    execution,
}).strict();
export const teamworkSource = z.object({
  version: z.literal(2), owner: id, observedAt: stamp, coverage: z.enum(["complete", "partial"]),
  scanStartedAt: stamp.optional(),
  activeCoverage: z.enum(["complete", "partial"]).optional(),
  historyCoverage: z.enum(["complete", "partial"]).optional(),
  counts: teamworkCounts, more: z.boolean(),
  rows: z.array(teamworkRow).max(128),
  history: z.array(teamworkRow).max(128).optional(),
  historyMore: z.boolean().optional(),
});
export const teamworkEnvelope = teamworkSource.extend({
  counts: z.record(z.string(), stamp),
  rows: z.array(z.unknown()).max(128),
  history: z.array(z.unknown()).max(128).optional(),
});
export const delegationSourceRow = delegationRow.extend({
  childId: id, control: binding, binding, serverId: id.nullable(), reconciling: z.boolean(),
  executionTurnId: z.string().min(1).max(512).optional(),
  packageId: id.optional(),
}).strict();
export const delegationSource = z.object({
  version: z.literal(2), owner: id, serverId: id, controller: id.nullable(), observedAt: stamp,
  coverage: z.enum(["complete", "partial"]), rows: z.array(z.unknown()).max(128), more: z.boolean(),
  activeCoverage: z.enum(["complete", "partial"]).optional(),
  historyCoverage: z.enum(["complete", "partial"]).optional(),
  currentMore: z.boolean().optional(), historyMore: z.boolean().optional(),
  historyPage: z.number().int().min(1).max(10_000).optional(),
});
export const delegationActivityRow = delegationRow.omit({ stage: true }).extend({
  childId: id, binding, stage: z.enum(delegationStates),
  packageId: id.optional(),
  execution,
  conversation: z.object({ agentId: id, workspaceId: id, closed: z.boolean() }).nullable(),
});

export const collaborationOutput = z.object({
  version: z.literal(1),
  thread: id.nullable(),
  delegation: z.object({
    coverage, observedAt: stamp, controller: id.nullable(),
    controllerVerified: z.literal(true).optional(),
    counts: delegationCounts, rows: z.array(delegationActivityRow).max(128), more: z.boolean(),
    historyCoverage: z.enum(["complete", "partial"]).optional(), historyMore: z.boolean().optional(),
  }),
  teamwork: teamworkSource.omit({ version: true, owner: true }).extend({ coverage }),
});
export type Collaboration = z.infer<typeof collaborationOutput>;
export type DelegationActivityRow = z.infer<typeof delegationActivityRow>;
export type TeamworkActivityRow = Collaboration["teamwork"]["rows"][number];
export const collaborationRpc = defineRpc({
  name: "collaboration.activity", input: targetSchema.extend({
    kind: z.enum(["delegation", "teamwork"]).optional(),
    fresh: z.literal(true).optional(),
    historyPage: z.number().int().min(1).max(10_000).optional(),
    historyBatch: z.string().min(1).max(1200).optional(),
  }), output: collaborationOutput,
});

export function emptyDelegationCounts(): Collaboration["delegation"]["counts"] {
  return { preparing: 0, pending: 0, running: 0, blocked: 0, candidate: 0, reconciling: 0, integrated: 0, retained: 0 };
}

export function unavailableCollaboration(thread: string | null, observedAt = Date.now()): Collaboration {
  return {
    version: 1, thread,
    delegation: { coverage: "unavailable", observedAt, controller: null, counts: emptyDelegationCounts(), rows: [], more: false },
    teamwork: { coverage: "unavailable", observedAt, more: false, rows: [], counts: {
      queued: 0, running: 0, idle: 0, awaiting_review: 0, settling: 0, needs_reconciliation: 0, settled: 0, settled_failed: 0,
    } },
  };
}
