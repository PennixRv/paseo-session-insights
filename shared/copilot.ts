import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { count } from "./account.ts";

export const copilotQuota = z.object({
  used: z.number().finite().nonnegative().optional(),
  limit: z.number().finite().positive().optional(),
  percent: z.number().finite().nonnegative().optional(),
  resetAt: count.optional(),
  unlimited: z.boolean(),
});
export const copilotUsage = z.object({
  input: count, output: count, requests: count, cache: z.number().min(0).max(100).nullable(),
});

export const copilotRpc = defineRpc({
  name: "insights.copilot",
  input: z.strictObject({}),
  output: z.discriminatedUnion("state", [
    z.object({ state: z.literal("disabled") }),
    z.object({
      state: z.literal("enabled"),
      quota: copilotQuota.optional(),
      usage: copilotUsage.optional(),
      quotaStale: z.boolean().optional(),
      usageStale: z.boolean().optional(),
    }),
  ]),
});

export type CopilotReading = z.output<typeof copilotRpc.output>;

export function currentCopilotReading(reading: CopilotReading, now: number): CopilotReading {
  return reading.state === "enabled" && reading.quota?.resetAt !== undefined && reading.quota.resetAt <= now
    ? { state: "enabled" } : reading;
}
