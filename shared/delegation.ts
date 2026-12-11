import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const identity = z.string().min(1).max(128);
const attempt = z.string().regex(/^[0-9a-f]{32}$/);
const target = z.object({ workspaceId: identity, agentId: identity }).strict();
export const delegationRow = z.object({
  task: identity, title: z.string().max(160), attempt: attempt.nullable(),
  stage: z.enum(["preparing", "pending", "running", "blocked", "candidate", "integrated", "retained"]),
  evidence: z.string().max(512), agentId: identity.nullable(), workspaceId: identity.nullable(),
  review: z.object({ headCommit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/).nullable(),
    checks: z.number().int().nonnegative(), limitations: z.number().int().nonnegative(),
    remaining: z.number().int().nonnegative() }).nullish(),
  archiveable: z.boolean(), archived: z.boolean(),
});
export type DelegationRow = z.infer<typeof delegationRow>;
export const delegationProjection = z.object({ version: z.literal(1), rows: z.array(delegationRow).max(128) });
export const delegationRead = defineRpc({ name: "delegation.read", input: target, output: delegationProjection });
export const delegationArchive = defineRpc({ name: "delegation.archive",
  input: target.extend({ task: identity, attempt }),
  output: z.object({ version: z.literal(1), archived: z.literal(true) }),
});
