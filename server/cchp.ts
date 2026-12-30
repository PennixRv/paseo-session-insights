import { z } from "zod";
import type { Metric, Unavailable } from "../shared/metrics.ts";
import { projectGateway } from "./usage.ts";

const integer = z.number().nonnegative().int().max(Number.MAX_SAFE_INTEGER);
const billingRetentionMs = 300_000;
const scanRetentionMs = 900_000;
const maxBillingRows = 20_000;
const rowSchema = z.object({
  requestId: z.string().min(1).max(256),
  sessionId: z.string().nullable(),
  clientSessionId: z.string().nullish(),
  apiKeyId: z.string().nullable(),
  completedAt: z.string().nullable(),
  streaming: z.boolean(),
  status: z.string(),
  ttftMs: integer.nullish(),
  tpsMilli: integer.nullish(),
  tpsBasis: z.enum(["ttfb", "ttft"]).nullish(),
  costUnits: z.unknown().optional(),
  adjustedCostUnits: z.unknown().optional(),
});
const pageSchema = z.object({ page: z.object({
  items: z.array(rowSchema).max(200),
  nextCursor: z.string().max(2048).min(1).nullable(),
  totalIsLowerBound: z.boolean().optional(),
}) });

type Options = { baseUrl: string; token: string; apiKeyId: string };
type StreamSample = { id: string; threadId: string; streaming: boolean; completedAt: number;
  ttftMs?: number; tps?: number; basis?: "ttfb" | "ttft" };
type Scan = ReturnType<typeof newScan>;

function newScan(end?: string) {
  return { end, cursor: null as string | null, finished: false, complete: false, capped: false, lowerBound: false,
    cursors: new Set<string>(), charges: new Map<string, number | null>(), total: 0n, unsettled: 0,
    latest: undefined as StreamSample | undefined, latestCompletedAt: 0, latestCompletedId: "" };
}

class GatewayError extends Error {
  readonly state: Unavailable;
  constructor(state: Unavailable) {
    super(state);
    this.state = state;
  }
}

class GatewayUnavailable extends Error {}

function isNetworkFailure(error: unknown): boolean {
  if (!(error instanceof TypeError) || !(error.cause instanceof Error)) return false;
  const cause = error.cause as Error & { code?: string };
  return /^(?:EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ECONNRESET|ECONNREFUSED|UND_ERR_(?:SOCKET|CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT))$/
    .test(cause.code ?? "");
}

function readCharge(row: z.infer<typeof rowSchema>): number | null {
  const units = integer.safeParse(row.adjustedCostUnits ?? row.costUnits);
  if (row.completedAt == null || row.adjustedCostUnits === undefined || !units.success) {
    return null;
  }
  return units.data;
}

function unavailable(state: Unavailable, costInfo?: Pick<Metric, "hasMoreBilling" | "retryAt">) {
  const metric: Metric = { source: "cchp", state };
  return { ttft: metric, tps: metric, cost: costInfo ? { ...metric, ...costInfo } : metric };
}

async function boundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing gateway response body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 768 * 1024) throw new Error("Gateway response exceeds limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createCchpReader(options: Options, fetchImpl = globalThis.fetch, clock = Date.now) {
  let retryAt = 0;
  const costByThread = new Map<string, { touchedAt: number; expires: number; metric?: Metric; scan?: Scan }>();
  const performanceByThread = new Map<string, { touchedAt: number; scan?: Scan; metrics?: { ttft?: Metric; tps?: Metric } }>();
  const active = new Map<string, ReturnType<typeof read>>();
  async function read(threadId: string, lifetime: AbortSignal) {
    if (lifetime.aborted) return unavailable("error");
    const now = clock();
    for (const [id, cost] of costByThread) {
      if (cost.scan ? now - Date.parse(cost.scan.end ?? "") >= scanRetentionMs
        : cost.touchedAt + billingRetentionMs <= now) costByThread.delete(id);
    }
    for (const [id, value] of performanceByThread) {
      if (value.touchedAt + scanRetentionMs <= now) performanceByThread.delete(id);
    }
    const cached = costByThread.get(threadId);
    if (now < retryAt) {
      return unavailable("rate-limited", {
        retryAt,
        hasMoreBilling: cached?.scan ? true : undefined,
      });
    }
    const scan = cached?.metric && cached.expires > now ? undefined :
      cached?.scan ?? newScan(new Date(now).toISOString());
    const previousCursor = scan?.cursor;
    const previousPerformance = performanceByThread.get(threadId);
    let performance: { ttft?: Metric; tps?: Metric } = Object.fromEntries(
      Object.entries(previousPerformance?.metrics ?? {}).filter(([, metric]) => metric && "value" in metric)
        .map(([id, metric]) => [id, { ...metric, state: "stale" }]));
    function retainedPerformance(state: Unavailable) {
      const { ttft, tps } = unavailable(state);
      return { ttft, tps, ...Object.fromEntries(Object.entries(previousPerformance?.metrics ?? {}).map(([id, metric]) =>
        [id, metric && "value" in metric ? { ...metric, state: "stale" } : metric])) };
    }
    function oldCost() {
      const last = cached?.metric;
      const coverageEnd = last?.sampleAt ?? last?.observedAt;
      return last && "value" in last && coverageEnd !== undefined && clock() - coverageEnd < billingRetentionMs
        ? last : undefined;
    }
    function projectCost(scan: Scan, observedAt: number): Metric {
      const cutoff = scan.end ? Date.parse(scan.end) : observedAt;
      const info = { source: "cchp", observedAt, ...(cutoff === observedAt ? {} : { sampleAt: cutoff }),
        basis: "按请求查询上界筛选，金额为扫描时已结算值" } as const;
      if (scan.charges.size === scan.unsettled)
        return { ...info, state: scan.unsettled || !scan.complete ? "waiting" : "no-records" };
      // CCHP's billing ledger uses 10^10 units per credit.
      const digits = String(scan.total).padStart(11, "0");
      const amount = `${digits.slice(0, -10)}.${digits.slice(-10)}`.replace(/\.?0+$/, "");
      const value = [{ currency: "CRED", amount }];
      if (scan.capped) return { ...info, value, state: "partial", basis: "账本超过单次核对上限，显示部分金额" };
      if (scan.finished && now - cutoff >= 60_000) {
        return { ...info, value, state: "stale", basis: "按请求查询上界筛选，本轮金额扫描较早" };
      }
      return { ...info, value, state: scan.complete && !scan.unsettled ? "ready" : "partial" };
    }
    function saveCost(value: NonNullable<typeof cached>) {
      costByThread.delete(threadId);
      if (costByThread.size >= 16) {
        const oldest = costByThread.keys().next();
        if (!oldest.done) costByThread.delete(oldest.value);
      }
      costByThread.set(threadId, value);
    }
    try {
      const endpoint = new URL(options.baseUrl);
      if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
        endpoint.pathname !== "/" || endpoint.search || endpoint.hash ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(options.apiKeyId)) return unavailable("unsupported");
      endpoint.pathname = "/api/account/usage/logs";
      endpoint.searchParams.set("sessionId", threadId);
      endpoint.searchParams.set("apiKeyIds", options.apiKeyId);
      endpoint.searchParams.set("sort", "startedAtDesc");
      async function collect(scan: Scan, maxPages: number, signal: AbortSignal, sample: boolean, charge = !sample) {
        const url = new URL(endpoint);
        url.searchParams.set("limit", scan.end ? "200" : "100");
        if (scan.end) url.searchParams.set("end", scan.end);
        for (let i = 0; i < maxPages && !scan.finished && !signal.aborted; i++) {
          if (scan.cursor) url.searchParams.set("cursor", scan.cursor);
          let page: z.infer<typeof pageSchema>["page"];
          try {
            const response = await fetchImpl(url.href, {
              method: "GET",
              headers: { Authorization: `Bearer ${options.token}`, Accept: "application/json" },
              redirect: "error", signal,
            });
            if (!response.ok) {
              await response.body?.cancel().catch(() => {});
              if (response.status === 403 || response.status === 401) throw new GatewayError("forbidden");
              if (response.status === 429) {
                const retryAfter = response.headers.get("retry-after");
                const millis = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 :
                  retryAfter && Number.isFinite(Date.parse(retryAfter)) ? Date.parse(retryAfter) - clock() : 30_000;
                retryAt = Math.min(8_640_000_000_000_000, clock() + Math.max(1000, millis));
                throw new GatewayError("rate-limited");
              }
              if (response.status >= 500) throw new GatewayUnavailable();
              throw new GatewayError("error");
            }
            page = pageSchema.parse(await boundedJson(response)).page;
          } catch (error) {
            if (!(error instanceof GatewayError) && signal.aborted && !lifetime.aborted) break;
            if (isNetworkFailure(error)) throw new GatewayUnavailable();
            throw error;
          }
          scan.lowerBound ||= page.totalIsLowerBound === true;
          for (const row of page.items) {
            if (row.apiKeyId !== options.apiKeyId || row.sessionId !== threadId ||
              (row.clientSessionId != null && row.clientSessionId !== threadId)) throw new GatewayError("unlinked");
            const completedAt = row.completedAt == null ? null : Date.parse(row.completedAt);
            if (completedAt !== null && !Number.isFinite(completedAt)) throw new GatewayError("error");
            if (charge && scan.end) {
              const charge = readCharge(row);
              const previous = scan.charges.get(row.requestId);
              if (previous !== undefined && previous !== null) {
                if (charge !== null && charge !== previous) throw new GatewayError("error");
              } else if (previous === null || scan.charges.size < maxBillingRows) {
                scan.charges.set(row.requestId, charge);
                if (previous === undefined && charge === null) scan.unsettled++;
                if (charge !== null) {
                  if (previous === null) scan.unsettled--;
                  scan.total += BigInt(charge);
                }
              } else scan.capped = true;
            }
            if (!sample || completedAt === null || completedAt > Date.parse(scan.end!) ||
                row.status !== "succeeded" || !row.streaming) continue;
            if (completedAt > scan.latestCompletedAt ||
                completedAt === scan.latestCompletedAt && row.requestId > scan.latestCompletedId) {
              scan.latestCompletedAt = completedAt;
              scan.latestCompletedId = row.requestId;
            }
            if (row.ttftMs == null || row.tpsMilli == null || !row.tpsBasis) continue;
            const reading = {
              id: row.requestId, threadId, completedAt, streaming: true,
              ttftMs: row.ttftMs ?? undefined,
              tps: row.tpsMilli == null ? undefined : row.tpsMilli / 1000,
              basis: row.tpsBasis ?? undefined,
            };
            const previous = scan.latest;
            if (!previous || reading.completedAt > previous.completedAt ||
                reading.completedAt === previous.completedAt && reading.id > previous.id) scan.latest = reading;
          }
          scan.cursor = page.nextCursor;
          if (scan.cursor === null || (scan.capped && !sample)) {
            scan.finished = true;
            scan.complete = (sample || !scan.capped) && !scan.lowerBound;
          } else {
            if (scan.cursors.has(scan.cursor)) throw new GatewayError("error");
            scan.cursors.add(scan.cursor);
          }
        }
      }
      async function withinBudget(timeout: number, read: (signal: AbortSignal) => Promise<void>) {
        if (lifetime.aborted) throw new GatewayError("error");
        const controller = new AbortController();
        const cancel = () => controller.abort();
        lifetime.addEventListener("abort", cancel, { once: true });
        const timer = setTimeout(cancel, timeout);
        try { await read(controller.signal); }
        finally {
          clearTimeout(timer);
          lifetime.removeEventListener("abort", cancel);
        }
      }
      let performanceScan = previousPerformance?.scan;
      if (!performanceScan || now - Date.parse(performanceScan.end!) >= scanRetentionMs)
        performanceScan = scan && !cached?.scan ? scan : newScan(new Date(now).toISOString());
      try {
        await withinBudget(4500, signal => collect(performanceScan!, 10, signal, true, performanceScan === scan));
        if (performanceScan === scan && scan.capped) {
          // Billing stops at its row limit; performance must still prove full-session coverage.
          performanceScan = { ...scan, charges: new Map(), total: 0n, unsettled: 0, capped: false };
          scan.finished = true;
          scan.complete = false;
        }
        if (performanceScan.complete) {
          const { ttft, tps } = projectGateway({ complete: true,
            requests: performanceScan.latest ? [performanceScan.latest] : [], charges: [] }, threadId, clock(), "cchp");
          const old = now - Date.parse(performanceScan.end!) > 15_000 ||
            performanceScan.latestCompletedAt > (performanceScan.latest?.completedAt ?? 0) ||
            performanceScan.latestCompletedAt === performanceScan.latest?.completedAt &&
              performanceScan.latestCompletedId > performanceScan.latest.id;
          performance = Object.fromEntries(Object.entries({ ttft, tps }).map(([id, metric]) =>
            [id, old && metric && "value" in metric ? { ...metric, state: "stale" } : metric]));
        } else performance = retainedPerformance("waiting");
        if (performanceByThread.size >= 16 && !performanceByThread.has(threadId))
          performanceByThread.delete(performanceByThread.keys().next().value!);
        performanceByThread.set(threadId, { touchedAt: clock(),
          scan: performanceScan.finished ? undefined : performanceScan,
          metrics: performanceScan.complete ? performance : previousPerformance?.metrics });
      } catch (error) {
        if (!(error instanceof GatewayUnavailable)) throw error;
        performance = retainedPerformance("error");
        performanceByThread.set(threadId, { touchedAt: clock(), scan: performanceScan,
          metrics: previousPerformance?.metrics });
        if (performanceScan === scan) throw error;
      }
      if (lifetime.aborted) throw new GatewayError("error");
      const readings = performance;
      if (scan && performanceScan !== scan) await withinBudget(cached?.scan ? 3000 : 4500,
        signal => collect(scan, cached?.scan ? 7 : 10, signal, false));
      if (lifetime.aborted) throw new GatewayError("error");
      const observedAt = clock();
      if (!scan) {
        if (cached) saveCost({ ...cached, touchedAt: observedAt });
        return { ...readings, cost: cached?.metric };
      }
      const projected = projectCost(scan, observedAt);
      const cost = projected && !scan.finished
        ? { ...projected, hasMoreBilling: true as const } : projected;
      saveCost({
        touchedAt: observedAt, expires: scan.finished && cost?.state !== "stale" ? observedAt + 60_000 : 0,
        metric: scan.finished ? cost : oldCost(), scan: scan.finished ? undefined : scan,
      });
      if (!scan.finished && scan.cursor === previousCursor) {
        return { ...readings, cost: { source: "cchp", state: "error", hasMoreBilling: true } satisfies Metric };
      }
      const last = oldCost();
      return { ...readings, cost: !scan.finished && last && "value" in last && cost
        ? { ...last, state: "stale" as const, hasMoreBilling: true as const, basis: "显示上次核对的金额" }
        : cost };
    } catch (error) {
      const state = error instanceof GatewayError ? error.state : "error";
      if (state === "forbidden" || state === "unlinked") {
        performance = {};
        performanceByThread.delete(threadId);
      }
      const failed = { ...unavailable(state), ...(!lifetime.aborted ? performance : {}) };
      if (error instanceof GatewayUnavailable && !lifetime.aborted) {
        const observedAt = clock();
        const recentCost = oldCost();
        const canResume = Boolean(scan?.cursor && !scan.finished);
        if (canResume) saveCost({ touchedAt: observedAt, expires: 0, metric: recentCost, scan });
        if (recentCost) return { ...failed, cost: {
          ...recentCost, state: "stale" as const, basis: "显示上次核对的金额",
          hasMoreBilling: canResume ? true as const : undefined,
        } };
        if (canResume && scan) {
          const cost = projectCost(scan, observedAt);
          return { ...failed, cost: { ...(cost ?? failed.cost), hasMoreBilling: true as const } };
        }
        return failed;
      }
      if (state === "rate-limited") {
        if (scan) saveCost({ touchedAt: clock(), expires: 0, metric: cached?.metric, scan });
        return { ...failed, cost: { ...failed.cost, retryAt, hasMoreBilling: scan ? true as const : undefined } };
      }
      costByThread.delete(threadId);
      return failed;
    }
  }
  return async (threadId: string | null, lifetime: AbortSignal) => {
    if (!threadId) return unavailable("waiting");
    if (lifetime.aborted) return unavailable("error");
    let pending = active.get(threadId);
    if (!pending) {
      pending = read(threadId, lifetime).finally(() => active.delete(threadId));
      active.set(threadId, pending);
    }
    return await pending;
  };
}
