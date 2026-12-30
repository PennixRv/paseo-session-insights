import { createHmac } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { accountPlan, count, type AccountSnapshot } from "../shared/account.ts";
import { runLifecycle } from "./lifecycle-cchp.ts";

const configSchema = z.strictObject({
  baseUrl: z.string().max(2048).refine(value => {
    try {
      const url = new URL(value);
      return !/[\s\\?#]/.test(value) && url.protocol === "https:" && url.pathname === "/" &&
        !url.username && !url.password && url.port !== "0";
    } catch { return false; }
  }),
  accountId: count.positive(),
  token: z.string().regex(/^[!-~]{1,4096}$/),
});
type Config = z.infer<typeof configSchema>;
type Lookup = Config | "disabled" | "missing-key" | "error";
const dateTime = z.iso.datetime({ offset: true });
const dateOnly = z.iso.date();
const shanghai = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
const minute = 60_000;

export async function accountConfig(signal: AbortSignal): Promise<Lookup> {
  try {
    const raw = await runLifecycle(["secrets", "paseo-session-insights", "--source", "sub2api",
      "--paseo-home", resolve(process.env.PASEO_HOME || join(homedir(), ".paseo")), "--private-stdout"], signal, 8192);
    if (!raw) return "disabled";
    const value = JSON.parse(raw);
    return value?.state === "missing-key" ? "missing-key" : configSchema.parse(value);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "disabled" : "error";
  }
}

const windowSchema = z.object({
  limit_window_seconds: count, used_percent: z.number().finite().nonnegative(), reset_at: count,
});
const quotaSchema = z.object({
  fetched_at: count,
  plan_type: z.unknown().optional(),
  rate_limit: z.object({ primary_window: windowSchema.nullish(), secondary_window: windowSchema.nullish() }).nullish(),
  rate_limit_reset_credits: z.object({
    available_count: count, credits: z.array(z.object({ expires_at: z.unknown().optional() })).max(1000).optional(),
  }).nullish(),
});
const model = z.object({
  requests: count, total_tokens: count, input_tokens: count, output_tokens: count,
  cache_creation_tokens: count, cache_read_tokens: count,
});
const statsSchema = z.object({
  summary: z.object({ total_tokens: count, total_requests: count }),
  history: z.array(z.object({ date: dateOnly })).max(31),
  models: z.unknown().optional(),
});
const identitySchema = z.object({
  id: count, platform: z.literal("openai"), type: z.literal("oauth"),
  credentials: z.object({
    subscription_expires_at: z.unknown().optional(), plan_type: z.unknown().optional(),
  }).nullish(),
});
const success = z.object({ code: z.literal(0), data: z.unknown() });
const plans = new Map<string, z.infer<typeof accountPlan>>([
  ["free", "Free"], ["go", "Go"], ["plus", "Plus"], ["prolite", "Pro 100"], ["pro", "Pro 200"],
  ["chatgptpro", "Pro 200"], ["promax", "Pro 500"], ["team", "Business"],
  ["selfservebusinessusagebased", "Business"], ["selfservebusinessprolite", "Business Premium"],
  ["business", "Enterprise"], ["enterprise", "Enterprise"], ["ent26", "Enterprise"],
  ["enterprisecbpusagebased", "Enterprise"], ["enterprisecbpautomation", "Enterprise (Automation)"],
  ["edu", "Edu"], ["eduplus", "Edu Plus"], ["edupro", "Edu Pro"],
]);
const parsePlan = (value: unknown) =>
  typeof value === "string" ? plans.get(value.trim().toLowerCase().replace(/[\s_-]+/g, "")) : undefined;

function parseQuota(payload: unknown, now: number) {
  const data = quotaSchema.parse(payload);
  if (data.fetched_at * 1000 > now + 10_000 || now - data.fetched_at * 1000 > minute)
    throw new Error("Expired quota snapshot");
  const windows = [data.rate_limit?.primary_window, data.rate_limit?.secondary_window]
    .filter(item => item && item.limit_window_seconds === 604800);
  const sevenDays = windows.length === 1 ? windows[0] : undefined;
  const window = sevenDays && sevenDays.reset_at > now / 1000
    ? { used: Math.min(100, sevenDays.used_percent), resetAt: sevenDays.reset_at } : null;
  const cards = data.rate_limit_reset_credits;
  const dates = (cards?.credits ?? []).flatMap(({ expires_at }) => {
    const checked = dateTime.safeParse(expires_at);
    return checked.success ? [checked.data] : [];
  }).sort((a, b) => Date.parse(a) - Date.parse(b));
  const incomplete = !!cards?.available_count && dates.length !== cards.available_count;
  return {
    window, plan: parsePlan(data.plan_type), observedAt: data.fetched_at * 1000,
    cards: cards ? { count: cards.available_count, incomplete,
      earliest: !incomplete && cards.available_count ? dates[0] : null } : null,
  };
}

function parseStats(payload: unknown, days: number, day: string) {
  const { summary, models, history } = statsSchema.parse(payload);
  const firstDay = new Date(Date.parse(`${day}T00:00:00Z`) - (days - 1) * 86400000).toISOString().slice(0, 10);
  if (!history.length || new Set(history.map(row => row.date)).size !== history.length ||
      history.some(row => row.date < firstDay || row.date > day)) throw new Error("Unverified statistics window");
  const { total_tokens: tokens, total_requests: requests } = summary;
  const rows = z.array(model).max(1000).safeParse(models);
  let cache: number | null = null;
  if (rows.success) {
    const sums = rows.data.reduce((out, row) => ({
      requests: out.requests + row.requests,
      tokens: out.tokens + row.total_tokens,
      cached: out.cached + row.cache_read_tokens,
      input: out.input + row.input_tokens + row.cache_creation_tokens + row.cache_read_tokens,
      complete: out.complete &&
        row.total_tokens === row.input_tokens + row.output_tokens + row.cache_creation_tokens + row.cache_read_tokens,
    }), { requests: 0, tokens: 0, cached: 0, input: 0, complete: true });
    if (sums.complete && sums.requests === requests && sums.tokens === tokens && sums.input > 0)
      cache = 100 * sums.cached / sums.input;
  }
  return { tokens, requests, cache };
}

class SourceError extends Error {
  readonly state: "forbidden" | "error" | "rate-limited";
  readonly wait: number;
  constructor(state: SourceError["state"], wait = 30_000) {
    super(state);
    this.state = state;
    this.wait = wait;
  }
}

async function fetchData(fetcher: typeof fetch, config: Config, path: string, signal: AbortSignal, now: number) {
  const response = await fetcher(new URL(path, config.baseUrl), {
    headers: { "x-api-key": config.token, accept: "application/json" },
    redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403, 404].includes(response.status)) throw new SourceError("forbidden");
    if (response.status === 429) {
      const raw = response.headers.get("retry-after");
      const wait = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : raw ? Date.parse(raw) - now : NaN;
      throw new SourceError("rate-limited", Number.isFinite(wait) ? Math.max(1000, wait) : minute);
    }
    throw new SourceError("error");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new SourceError("error");
  let bytes = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 512 * 1024) throw new SourceError("error");
      text += decoder.decode(value, { stream: true });
    }
    return success.parse(JSON.parse(text + decoder.decode())).data;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

type Reading<T> = { state: "ready" | "stale" | "error" | "rate-limited"; data?: T };
type Cache<T> = { data?: T; checked: number; expires: number; retry: number; state: Reading<T>["state"] };
const blank = <T>() => ({ checked: 0, expires: 0, retry: 0, state: "error" } as Cache<T>);

export function createAccountReader(lookup = accountConfig, fetcher = globalThis.fetch, clock = Date.now) {
  let current: { config: Config; source: ReturnType<typeof bind>; binding: string } | undefined;
  let pendingLookup: Promise<Lookup> | undefined;
  function bind(config: Config) {
    const root = `/api/v1/admin/accounts/${config.accountId}`;
    const usage = { today: blank<ReturnType<typeof parseStats>>(), week: blank<ReturnType<typeof parseStats>>(),
      month: blank<ReturnType<typeof parseStats>>() };
    let date = "";
    const quota = blank<ReturnType<typeof parseQuota>>();
    const identity = blank<{ expires: string | null; plan?: z.infer<typeof accountPlan> }>();
    let deniedUntil = 0;
    let denialGeneration = 0;
    let denied = false;
    let limitedUntil = 0;
    let pending: Promise<AccountSnapshot> | undefined;
    let quotaPending: Promise<Reading<ReturnType<typeof parseQuota>>> | undefined;
    function deny() {
      denied = true;
      denialGeneration++;
      deniedUntil = clock() + minute;
      for (const cell of [quota, identity, ...Object.values(usage)]) Object.assign(cell, blank(), { data: undefined });
    }
    async function refresh(signal: AbortSignal): Promise<AccountSnapshot> {
      const now = clock();
      if (now < deniedUntil) return { state: "forbidden" };
      const generation = denialGeneration;
      const recovering = denied;
      const day = shanghai.format(now);
      if (day !== date) {
        date = day;
        for (const period of ["today", "week", "month"] as const) usage[period] = blank();
      }
      let forbidden = false;
      async function read<T>(cell: Cache<T>, path: string, parse: (data: unknown) => T,
        expiry?: (data: T) => number): Promise<Reading<T>> {
        if (now >= cell.expires && now >= cell.retry && now >= limitedUntil) {
          try {
            const data = parse(await fetchData(fetcher, config, path, signal, now));
            if (generation !== denialGeneration) return { state: "error" };
            Object.assign(cell, { data, checked: clock(), retry: 0, state: "ready",
              expires: Math.min(now + minute, expiry ? expiry(data) : Infinity) });
          } catch (error) {
            const fault = error instanceof SourceError ? error : new SourceError("error");
            if (fault.state === "forbidden") { forbidden = true; deny(); }
            if (fault.state === "rate-limited") limitedUntil = Math.max(limitedUntil, now + fault.wait);
            cell.retry = now + fault.wait;
            cell.state = fault.state === "rate-limited" ? "rate-limited" : "error";
          }
        }
        if (cell.state === "ready") return { state: "ready", data: cell.data };
        if (cell.data !== undefined && now < cell.checked + 6 * minute) return { state: "stale", data: cell.data };
        cell.data = undefined;
        return { state: now < limitedUntil ? "rate-limited" : cell.state };
      }
      const currentQuota = quotaPending ??= read(quota, `/api/v1/admin/openai/accounts/${config.accountId}/quota`,
        raw => parseQuota(raw, clock()), data => data.window ? data.window.resetAt * 1000 : Infinity)
        .finally(() => { quotaPending = undefined; });
      const [identityReading, today, week, month] = await Promise.all([
        read(identity, root, raw => {
          const item = identitySchema.safeParse(raw);
          if (!item.success || item.data.id !== config.accountId) throw new SourceError("forbidden");
          const expires = z.union([dateOnly, dateTime]).safeParse(item.data.credentials?.subscription_expires_at);
          return { expires: expires.success ? expires.data : null, plan: parsePlan(item.data.credentials?.plan_type) };
        }),
        read(usage.today, `${root}/stats?days=1`, raw => parseStats(raw, 1, day)),
        read(usage.week, `${root}/stats?days=7`, raw => parseStats(raw, 7, day)),
        read(usage.month, `${root}/stats?days=30`, raw => parseStats(raw, 30, day)),
      ]);
      const recoveredQuota = recovering ? await currentQuota : undefined;
      if (forbidden || generation !== denialGeneration ||
          recovering && (recoveredQuota?.state !== "ready" || identityReading.state !== "ready")) {
        return { state: "forbidden" };
      }
      if (recovering) denied = false;
      const data = quota.data;
      const quotaState = data && clock() >= quota.expires ? "stale" : quota.state;
      const window = data?.window && data.window.resetAt * 1000 > clock() ? data.window : null;
      const rolled = shanghai.format(clock()) !== day;
      return {
        state: "enabled", observedAt: clock(), quotaObservedAt: data?.observedAt,
        plan: data?.plan ?? identityReading.data?.plan,
        quota: { state: quotaState, data: data && { window, cards: data.cards } },
        subscription: { state: identityReading.state, data: identityReading.data?.expires },
        today: rolled ? { state: "error" } : today, week: rolled ? { state: "error" } : week,
        month: rolled ? { state: "error" } : month,
      };
    }
    return Object.assign(
      (signal: AbortSignal) => pending ??= refresh(signal).finally(() => { pending = undefined; }),
      { denied: () => denied },
    );
  }
  return async (signal: AbortSignal, statusOnly = false): Promise<AccountSnapshot> => {
    pendingLookup ??= lookup(signal).catch(() => "error" as const).finally(() => { pendingLookup = undefined; });
    const config = await pendingLookup;
    if (signal.aborted) return { state: "error" };
    if (typeof config === "string") {
      current = undefined;
      return { state: config };
    }
    if (!current || current.config.baseUrl !== config.baseUrl || current.config.accountId !== config.accountId ||
        current.config.token !== config.token) {
      const binding = createHmac("sha256", config.token)
        .update(JSON.stringify(["paseo-session-insights/sub2api/v2", new URL(config.baseUrl).origin, config.accountId]))
        .digest("hex");
      current = { config, source: bind(config), binding };
    }
    const selected = current;
    if (statusOnly) return { state: selected.source.denied() ? "forbidden" : "available", binding: selected.binding };
    const result = await selected.source(signal);
    if (current !== selected || signal.aborted) return { state: "error" };
    return result.state === "enabled" || result.state === "forbidden" ? { ...result, binding: selected.binding } : result;
  };
}
