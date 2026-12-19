import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { count } from "../shared/account.ts";
import { copilotQuota, copilotUsage, currentCopilotReading, type CopilotReading } from "../shared/copilot.ts";
import { runLifecycle } from "./lifecycle-cchp.ts";

const source = z.strictObject({
  baseUrl: z.url({ protocol: /^https$/ }).refine(url => {
    const parsed = new URL(url);
    return parsed.pathname === "/" && !parsed.username && !parsed.password && !/[?#\\\s]/.test(url);
  }),
  token: z.string().regex(/^[!-~]{1,4096}$/),
});
type Source = z.output<typeof source>;
const subscription = z.object({
  provider: z.literal("github-copilot"),
  windows: z.array(z.object({
    id: z.string(), unlimited: z.boolean().optional(),
    used: z.number().finite().optional(), limit: z.number().finite().optional(),
    usedPercent: z.number().finite().optional(),
    resetDate: z.union([z.iso.date(), z.iso.datetime({ offset: true })]).optional(),
  })),
});

const eventsPage = z.object({
  page: count, page_size: count, period: z.literal("this_month"), total: count, total_pages: count,
  range: z.object({ start_ms: count, end_ms: count }),
  items: z.array(z.object({
    id: count, created_at_ms: count, source: z.string(),
    input_tokens: count, output_tokens: count, cache_read_input_tokens: count, cache_creation_input_tokens: count,
  })).max(100),
});
type Page = z.output<typeof eventsPage>;

async function readSource(signal: AbortSignal): Promise<Source | undefined> {
  const home = resolve(process.env.PASEO_HOME || join(homedir(), ".paseo"));
  const raw = await runLifecycle(["secrets", "paseo-session-insights", "--source", "copilot",
    "--paseo-home", home, "--private-stdout"], signal, 8192);
  return raw ? source.parse(JSON.parse(raw)) : undefined;
}

class ViewerScopeError extends Error {}

function viewer(config: Source, fetchImpl: typeof fetch) {
  return async (path: string, signal: AbortSignal) => {
    const response = await fetchImpl(new URL(path, config.baseUrl), {
      headers: { Authorization: `Bearer ${config.token}`, Accept: "application/json" },
      redirect: "error", signal,
    });
    if (response.status === 401 || response.status === 403 ||
      (response.ok && response.headers.get("X-API-Key-Usage-Isolated") !== "false")) {
      throw new ViewerScopeError();
    }
    if (!response.ok) throw new Error("Copilot Viewer unavailable");
    return response.json() as Promise<unknown>;
  };
}

function monthWindow(now: number) {
  const date = new Date(now);
  return {
    start: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1),
    end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1),
  };
}

function readQuota(raw: unknown) {
  const windows = subscription.parse(raw).windows.filter(item => item.id === "copilot:premium_interactions");
  if (windows.length !== 1) throw new Error("Copilot premium quota unavailable");
  const { used, limit, usedPercent, unlimited = false, resetDate } = windows[0];
  const resetAt = resetDate === undefined ? undefined : Date.parse(resetDate);
  return copilotQuota.parse({
    unlimited, resetAt,
    used: !unlimited && used !== undefined && used >= 0 ? used : undefined,
    limit: !unlimited && limit !== undefined && limit > 0 ? limit : undefined,
    percent: !unlimited && usedPercent !== undefined && usedPercent >= 0 ? usedPercent : undefined,
  });
}

async function readUsage(get: ReturnType<typeof viewer>, start: number, resetAt: number, signal: AbortSignal) {
  const pageSize = 100;
  const page = async (index: number): Promise<Page> => {
    const result = eventsPage.parse(await get(`/token-usage/events?period=this_month&page=${index}&page_size=${pageSize}`, signal));
    if (result.page !== index || result.page_size !== pageSize ||
      result.range.start_ms !== start || result.range.end_ms <= start || result.range.end_ms > resetAt ||
      result.total_pages !== Math.max(1, Math.ceil(result.total / pageSize)) ||
      result.items.length !== Math.min(pageSize, Math.max(0, result.total - (index - 1) * pageSize))) {
      throw new Error("Copilot usage window changed");
    }
    return result;
  };
  const first = await page(1);
  if (first.total_pages > 25) throw new Error("Copilot usage is above the scan budget");
  const ids = new Set<number>();
  let previous: Page["items"][number] | undefined;
  let input = 0, output = 0, requests = 0, cacheRead = 0;
  for (let index = 1; index <= first.total_pages; index++) {
    const result = index === 1 ? first : await page(index);
    if (result.total !== first.total) throw new Error("Copilot usage changed during the scan");
    for (const item of result.items) {
      if (ids.has(item.id) || item.created_at_ms < start || item.created_at_ms >= result.range.end_ms ||
        (previous && (item.created_at_ms > previous.created_at_ms ||
          (item.created_at_ms === previous.created_at_ms && item.id >= previous.id)))) {
        throw new Error("Copilot usage page is inconsistent");
      }
      ids.add(item.id);
      previous = item;
      if (item.source !== "copilot") continue;
      input += item.input_tokens + item.cache_read_input_tokens + item.cache_creation_input_tokens;
      output += item.output_tokens;
      cacheRead += item.cache_read_input_tokens;
      requests++;
    }
  }
  const checked = await page(1);
  if (checked.total !== ids.size || checked.items.some((item, index) => item.id !== first.items[index]?.id)) {
    throw new Error("Copilot usage changed before validation");
  }
  return copilotUsage.parse({ input, output, requests, cache: input === 0 ? null : cacheRead / input * 100 });
}

export function createCopilotReader(signal: AbortSignal, config = readSource, fetchImpl = globalThis.fetch, clock = Date.now) {
  let reading: CopilotReading = { state: "disabled" };
  let binding: Source | undefined;
  let nextQuota = 0, nextUsage = 0;
  let quotaRead: Promise<void> | undefined;
  let usageRead: Promise<void> | undefined;
  let usageAt: number | undefined;

  function refreshUsage(get: ReturnType<typeof viewer>, selection: Source, resetAt: number) {
    const now = clock();
    const { start, end } = monthWindow(now);
    if (resetAt !== end || usageRead || now < nextUsage) return;
    nextUsage = now + 15 * 60_000;
    const current = () => !signal.aborted && binding === selection &&
      reading.state === "enabled" && reading.quota?.resetAt === resetAt && clock() < resetAt;
    usageRead = readUsage(get, start, resetAt, AbortSignal.any([signal, AbortSignal.timeout(15_000)])).then(usage => {
      if (current() && reading.state === "enabled") reading = { ...reading, usage, usageStale: false };
    }, (error: unknown) => {
      if (!current() || reading.state !== "enabled") return;
      reading = error instanceof ViewerScopeError
        ? { ...reading, usage: undefined, usageStale: false }
        : { ...reading, usageStale: Boolean(reading.usage) };
    }).finally(() => { usageRead = undefined; });
  }

  async function refresh() {
    try {
      const selected = await config(signal);
      if (!selected || signal.aborted) {
        binding = undefined;
        reading = { state: "disabled" };
        usageAt = undefined;
        nextUsage = 0;
        return;
      }
      if (selected.baseUrl !== binding?.baseUrl || selected.token !== binding.token) {
        binding = selected;
        reading = { state: "enabled" };
        usageAt = undefined;
        nextUsage = 0;
      }
      const get = viewer(selected, fetchImpl);
      const next = readQuota(await get("/usage/github-copilot", AbortSignal.any([signal, AbortSignal.timeout(5_000)])));
      if (signal.aborted) return;
      const prior = reading.state === "enabled" ? reading.quota : undefined;
      const sameWindow = prior?.resetAt !== undefined && prior.resetAt > clock() &&
        (next.resetAt === undefined || next.resetAt === prior.resetAt);
      const sameLimit = sameWindow && !next.unlimited && !prior.unlimited &&
        (next.limit === undefined || next.limit === prior.limit);
      const quota = {
        ...next,
        resetAt: next.resetAt ?? (sameWindow ? prior.resetAt : undefined),
        used: next.used ?? (sameLimit ? prior.used : undefined),
        limit: next.limit ?? (sameLimit ? prior.limit : undefined),
        percent: next.percent ?? (sameLimit ? prior.percent : undefined),
      };
      const quotaStale = quota.resetAt !== next.resetAt || quota.used !== next.used ||
        quota.limit !== next.limit || quota.percent !== next.percent;
      const retainUsage = quota.resetAt !== undefined && quota.resetAt === usageAt && quota.resetAt > clock();
      if (!retainUsage) nextUsage = 0;
      usageAt = quota.resetAt;
      reading = {
        ...(retainUsage && reading.state === "enabled" ? reading : { state: "enabled" }),
        quota, quotaStale,
      };
      if (quota.resetAt !== undefined) refreshUsage(get, binding, quota.resetAt);
    } catch (error) {
      if (reading.state !== "enabled" || signal.aborted) return;
      if (error instanceof ViewerScopeError || reading.quota?.resetAt === undefined || reading.quota.resetAt <= clock()) {
        reading = { state: "enabled" };
      } else {
        reading = { ...reading, quotaStale: true, usageStale: Boolean(reading.usage) };
      }
    }
  }
  return async (): Promise<CopilotReading> => {
    if (signal.aborted) return { state: "disabled" };
    if (!quotaRead && clock() >= nextQuota) {
      nextQuota = clock() + 60_000;
      quotaRead = refresh().finally(() => { quotaRead = undefined; });
    }
    await quotaRead;
    await usageRead;
    return currentCopilotReading(reading, clock());
  };
}
