import { emptySnapshot, sessionMetricIds, sessionSnapshot, type Metric, type SessionSnapshot } from "../shared/metrics.ts";

const refreshInterval = 15_000;
const settleDelay = 5_000;
const retryDelays = [2_000, 4_000, 8_000];
const performanceIds = ["ttft", "tps"] as const;
type Performance = Partial<Record<typeof performanceIds[number], Metric>>;
const performanceKey = Symbol.for("paseo-session-insights/performance-cache/v1");
const app = globalThis as typeof globalThis & { [performanceKey]?: Map<string, Performance> };
const recentPerformance = app[performanceKey] ??= new Map<string, Performance>();

export function createSession(read: () => Promise<SessionSnapshot>, clock = Date.now, binding?: string) {
  let current = sessionSnapshot(emptySnapshot("loading"));
  let performance = binding === undefined ? undefined : recentPerformance.get(binding);
  const listeners = new Set<() => void>();
  let readers = 0;
  let generation = 0;
  let nextReadAt = 0;
  let inFlight: Promise<void> | undefined;
  let disposed = false;
  let foreground = false;
  let connected = true;
  let failures = 0;
  let running = false;
  let settleAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status = { running, reading: false };

  function notify() {
    status = { running, reading: !!inFlight };
    for (const listener of listeners) listener();
  }

  const visible = () => !disposed && readers > 0 && foreground && connected;
  const retrying = () => failures > 0 && failures <= retryDelays.length;

  function schedule() {
    clearTimeout(timer);
    if (!visible() || inFlight || (!retrying() && !running && settleAt === undefined)) return;
    const due = Math.max(nextReadAt, retrying() ? 0 : settleAt ?? 0);
    timer = setTimeout(() => {
      if (clock() < due) schedule();
      else void refresh(true);
    }, Math.min(2_147_483_647, Math.max(0, due - clock())));
  }

  function publish(snapshot: SessionSnapshot) {
    current = snapshot;
    const next: Performance = {};
    for (const id of performanceIds) {
      const reading = snapshot.metrics[id];
      if (reading.state === "ready" || reading.state === "partial") next[id] = reading;
      else if (reading.state === "waiting" || reading.state === "loading" || reading.state === "error" ||
          reading.state === "rate-limited" || reading.state === "stale") {
        const previous = performance?.[id];
        if (previous) next[id] = previous;
      }
    }
    performance = next.ttft || next.tps ? next : undefined;
    if (binding !== undefined) {
      recentPerformance.delete(binding);
      if (performance) {
        recentPerformance.set(binding, performance);
        if (recentPerformance.size > 128) {
          const oldest = recentPerformance.keys().next().value;
          if (oldest !== undefined) recentPerformance.delete(oldest);
        }
      }
    }
  }

  function failed(snapshot: SessionSnapshot) {
    publish(snapshot);
    failures++;
    nextReadAt = clock() + (retryDelays[failures - 1] ?? refreshInterval);
  }

  function resume() {
    if (!visible()) return;
    failures = 0;
    if (!inFlight) {
      nextReadAt = 0;
      void refresh(true);
    }
  }

  function refresh(automatic = false): Promise<void> {
    if (inFlight) return inFlight;
    if (disposed || (automatic && (!visible() || clock() < nextReadAt))) return Promise.resolve();
    const expected = generation;
    clearTimeout(timer);
    const request = Promise.resolve().then(async () => {
      if (disposed || expected !== generation || (automatic && !visible())) return;
      const startedAt = clock();
      if (settleAt !== undefined && startedAt >= settleAt) settleAt = undefined;
      nextReadAt = startedAt + refreshInterval;
      const snapshot = await read();
      if (disposed || expected !== generation) return;
      const state = snapshot.metrics.input.state;
      if ((state === "error" || state === "unlinked" || state === "rate-limited") &&
          sessionMetricIds.every(id => snapshot.metrics[id].state === state && !("value" in snapshot.metrics[id]))) {
        failed(snapshot);
        return;
      }
      failures = 0;
      publish(snapshot);
    }).catch(() => {
      if (disposed || expected !== generation) return;
      failed(sessionSnapshot(emptySnapshot("error")));
    }).finally(() => {
      if (inFlight === request) {
        inFlight = undefined;
        schedule();
        notify();
      }
    });
    inFlight = request;
    notify();
    return request;
  }

  return {
    current: () => current,
    performance: () => performance,
    status: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: () => refresh(),
    setRunning(active: boolean) {
      if (running === active) return;
      running = active;
      settleAt = !active ? clock() + settleDelay : undefined;
      if (active && visible()) void refresh(true);
      schedule();
      notify();
    },
    setForeground(active: boolean) {
      if (foreground === active) return;
      foreground = active;
      if (active) resume();
      schedule();
      notify();
    },
    setConnected(online: boolean) {
      if (connected === online) return;
      connected = online;
      if (online) resume();
      schedule();
    },
    attach() {
      readers++;
      if (visible()) {
        if (failures > 0 && readers === 1) resume();
        else if (settleAt === undefined || clock() >= settleAt) void refresh(true);
      }
      schedule();
      notify();
      return () => {
        readers--;
        schedule();
        notify();
      };
    },
    invalidate(nextBinding?: string) {
      if (binding !== undefined) recentPerformance.delete(binding);
      generation += 1;
      inFlight = undefined;
      nextReadAt = 0;
      failures = 0;
      settleAt = undefined;
      current = sessionSnapshot(emptySnapshot("loading"));
      binding = nextBinding;
      if (binding !== undefined) recentPerformance.delete(binding);
      performance = undefined;
      if (visible()) void refresh(true);
      schedule();
      notify();
    },
    dispose(forget = false) {
      if (forget && binding !== undefined) recentPerformance.delete(binding);
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type InsightSession = ReturnType<typeof createSession>;
