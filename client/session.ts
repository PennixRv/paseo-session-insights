import { emptySnapshot, sessionMetricIds, sessionSnapshot, type Metric, type SessionSnapshot } from "../shared/metrics.ts";

const refreshInterval = 15_000;
const settleDelay = 5_000;
const retryDelays = [2_000, 4_000, 8_000];
const performanceIds = ["ttft", "tps"] as const;
type Performance = Partial<Record<typeof performanceIds[number], Metric>>;
const sessionKey = Symbol.for("paseo-session-insights/session-cache/v2");
const app = globalThis as typeof globalThis & { [sessionKey]?: Map<string, {
  snapshot: SessionSnapshot; performance?: Performance; retainedAt: number;
}> };
const recentSessions = app[sessionKey] ??= new Map();
const retainMs = 2 * refreshInterval;
const transient = (state: Metric["state"]) =>
  state === "loading" || state === "waiting" || state === "error" || state === "rate-limited";

function withPrevious(snapshot: SessionSnapshot, previous: SessionSnapshot | undefined): SessionSnapshot {
  if (!previous) return snapshot;
  const metrics = { ...snapshot.metrics };
  for (const id of sessionMetricIds) {
    const prior = previous.metrics[id];
    if (transient(metrics[id].state) && "value" in prior) metrics[id] = { ...prior, state: "stale" };
  }
  return { ...snapshot, metrics };
}

export function createSession(read: () => Promise<SessionSnapshot>, clock = Date.now, binding?: string) {
  const remembered = binding === undefined ? undefined : recentSessions.get(binding);
  let trusted = remembered && clock() < remembered.retainedAt + retainMs ? remembered : undefined;
  let current = withPrevious(sessionSnapshot(emptySnapshot("loading")), trusted?.snapshot);
  let performance = trusted?.performance;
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
  let status = { running, reading: false, connected };

  function notify() {
    status = { running, reading: !!inFlight, connected };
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
    current = withPrevious(snapshot, trusted && clock() < trusted.retainedAt + retainMs ? trusted.snapshot : undefined);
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
    if (sessionMetricIds.some(id => "value" in snapshot.metrics[id])) {
      trusted = { snapshot, performance, retainedAt: clock() };
    } else if (sessionMetricIds.every(id => !transient(snapshot.metrics[id].state) && !("value" in snapshot.metrics[id]))) {
      trusted = undefined;
    }
    if (binding !== undefined) {
      recentSessions.delete(binding);
      if (trusted) recentSessions.set(binding, trusted);
      if (recentSessions.size > 128) recentSessions.delete(recentSessions.keys().next().value!);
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
      else {
        generation++;
        inFlight = undefined;
        current = withPrevious(sessionSnapshot(emptySnapshot("error")),
          trusted && clock() < trusted.retainedAt + retainMs ? trusted.snapshot : undefined);
      }
      schedule();
      notify();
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
      if (binding !== undefined) recentSessions.delete(binding);
      generation += 1;
      inFlight = undefined;
      nextReadAt = 0;
      failures = 0;
      settleAt = undefined;
      current = sessionSnapshot(emptySnapshot("loading"));
      binding = nextBinding;
      if (binding !== undefined) recentSessions.delete(binding);
      trusted = undefined;
      performance = undefined;
      if (visible()) void refresh(true);
      schedule();
      notify();
    },
    dispose(forget = false) {
      if (forget && binding !== undefined) recentSessions.delete(binding);
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type InsightSession = ReturnType<typeof createSession>;
