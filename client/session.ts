import { emptySnapshot, sessionMetricIds, sessionSnapshot, type Metric, type SessionMetricId, type SessionSnapshot } from "../shared/metrics.ts";

const refreshInterval = 15_000;
const settleDelay = 5_000;
const retryDelays = [2_000, 4_000, 8_000];
const performanceIds = ["ttft", "tps"] as const;
type Performance = Partial<Record<typeof performanceIds[number], Metric>>;
type Retained = Partial<Record<SessionMetricId, { metric: Extract<Metric, { value: unknown }>; at: number }>>;
const sessionKey = Symbol.for("paseo-session-insights/session-cache/v3");
const app = globalThis as typeof globalThis & { [sessionKey]?: Map<string, { metrics: Retained; performance?: Performance }> };
const recentSessions = app[sessionKey] ??= new Map();
const retainMs = 2 * refreshInterval;
const transient = (state: Metric["state"]) =>
  state === "loading" || state === "waiting" || state === "error" || state === "rate-limited";

function withPrevious(snapshot: SessionSnapshot, previous: Retained, now: number): SessionSnapshot {
  const metrics = { ...snapshot.metrics };
  for (const id of sessionMetricIds) {
    const prior = previous[id];
    if (transient(metrics[id].state) && prior && now < prior.at + retainMs)
      metrics[id] = { ...prior.metric, state: "stale" };
  }
  return { ...snapshot, metrics };
}

export function createSession(read: () => Promise<SessionSnapshot>, clock = Date.now, binding?: string) {
  const remembered = binding === undefined ? undefined : recentSessions.get(binding);
  let trusted: Retained = { ...remembered?.metrics };
  let current = withPrevious(sessionSnapshot(emptySnapshot("loading")), trusted, clock());
  function retainedPerformance(now: number, previous?: Performance): Performance | undefined {
    const values: Performance = {};
    for (const id of performanceIds) {
      const prior = trusted[id];
      if (prior && now < prior.at + retainMs) values[id] = prior.metric;
    }
    if (previous?.ttft === values.ttft && previous?.tps === values.tps) return previous;
    return values.ttft || values.tps ? values : undefined;
  }
  let performance = retainedPerformance(clock(), remembered?.performance);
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
    const now = clock();
    for (const id of sessionMetricIds) {
      const reading = snapshot.metrics[id];
      if ("value" in reading && (reading.state === "ready" || reading.state === "partial"))
        trusted[id] = { metric: reading, at: now };
      else if ((!transient(reading.state) && reading.state !== "stale") || now >= (trusted[id]?.at ?? 0) + retainMs)
        delete trusted[id];
    }
    current = withPrevious(snapshot, trusted, now);
    performance = retainedPerformance(now, performance);
    if (binding !== undefined) {
      recentSessions.delete(binding);
      if (Object.keys(trusted).length) recentSessions.set(binding, { metrics: { ...trusted }, performance });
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
        current = withPrevious(sessionSnapshot(emptySnapshot("error")), trusted, clock());
        performance = retainedPerformance(clock(), performance);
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
      trusted = {};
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
