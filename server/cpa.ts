import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { count, type AccountSnapshot } from "../shared/account.ts";
import { runLifecycle } from "./lifecycle-cchp.ts";

const window = z.strictObject({ used: z.number().min(0).max(100), resetAt: count });
const stats = z.strictObject({ tokens: count, requests: count, lastSeen: count.nullable(),
  cache: z.number().min(0).max(100).optional() });
const snapshot = z.strictObject({
  day: z.iso.date(), observedAt: count,
  plan: z.enum(["free", "go", "plus", "pro", "team", "business", "enterprise", "edu"]).optional(),
  quota: window.optional(), quotaObservedAt: count.optional(),
  cards: z.strictObject({ count, incomplete: z.boolean(),
    earliest: z.iso.datetime({ offset: true }).optional() }).optional(),
  subscription: z.iso.datetime({ offset: true }).optional(),
  today: stats.optional(), week: stats.optional(), month: stats.optional(),
});
const reply = z.union([
  z.strictObject({ state: z.literal("missing-key") }),
  z.strictObject({ state: z.literal("forbidden"), binding: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ binding: z.string().regex(/^[a-f0-9]{64}$/),
    snapshot: z.union([snapshot, z.strictObject({ state: z.literal("forbidden") })]).optional() }),
]);
const shanghai = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
const plans = {
  free: "Free", go: "Go", plus: "Plus", pro: "Pro 200", team: "Business",
  business: "Business", enterprise: "Enterprise", edu: "Edu",
} as const;

async function readLifecycle(statusOnly: boolean, signal: AbortSignal) {
  const home = resolve(process.env.PASEO_HOME || join(homedir(), ".paseo"));
  return await runLifecycle(["secrets", "paseo-session-insights", "--source", "cpa",
    "--paseo-home", home, "--private-stdout", ...(statusOnly ? ["--status-only"] : [])],
  signal, 8192, statusOnly ? 2000 : 10_000);
}

export function createAccountReader(read = readLifecycle, clock = Date.now) {
  let checking: Promise<AccountSnapshot> | undefined;
  let reading: Promise<AccountSnapshot> | undefined;

  async function load(statusOnly: boolean, signal: AbortSignal): Promise<AccountSnapshot> {
    try {
      const raw = await read(statusOnly, signal);
      if (signal.aborted) return { state: "error" };
      if (!raw) return { state: "disabled" };
      const value = reply.parse(JSON.parse(raw));
      if ("state" in value) return value;
      if (statusOnly) return { state: "available", binding: value.binding };
      const data = value.snapshot;
      if (data && "state" in data) return { state: "forbidden", binding: value.binding };
      const now = clock();
      if (!data || data.observedAt > now + 10_000 || now - data.observedAt > 60_000) return { state: "error" };
      const quota = data.quota && data.quota.resetAt * 1000 > now ? data.quota : null;
      const sameDay = data.day === shanghai.format(now);
      const recent = (result: z.output<typeof stats> | undefined) => ({
        state: !sameDay ? "stale" as const : result ? "ready" as const : "error" as const,
        data: sameDay && result ? { tokens: result.tokens, requests: result.requests, cache: result.cache ?? null } : undefined,
      });
      return {
        state: "enabled", binding: value.binding, observedAt: data.observedAt,
        quotaObservedAt: data.quotaObservedAt,
        plan: data.plan ? plans[data.plan] : undefined,
        quota: { state: quota ? "ready" : "error", data: {
          window: quota,
          cards: data.cards ? { ...data.cards, earliest: data.cards.earliest ?? null } : null,
        } },
        subscription: { state: "ready", data: data.subscription ?? null },
        today: recent(data.today), week: recent(data.week), month: recent(data.month),
      };
    } catch (error) {
      return { state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "disabled" : "error" };
    }
  }

  return (signal: AbortSignal, statusOnly = false) => statusOnly
    ? checking ??= load(true, signal).finally(() => { checking = undefined; })
    : reading ??= load(false, signal).finally(() => { reading = undefined; });
}
