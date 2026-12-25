import { emptySnapshot, sessionMetricIds, sessionSnapshot, type Metric, type SessionMetricId, type SessionSnapshot } from "../shared/metrics.ts";

const refreshInterval = 15_000;
const settleDelay = 5_000;
const retryDelays = [2_000, 4_000, 8_000];
type Retained = {
  metrics: Partial<Record<SessionMetricId, Extract<Metric, { value: unknown }>>>;
  task?: SessionSnapshot["activeTaskDirectory"];
  fixture?: boolean;
};
const sessionKey = Symbol.for("paseo-session-insights/session-cache/v5");
const app = globalThis as typeof globalThis & { [sessionKey]?: Map<string, Retained> };
const recentSessions = app[sessionKey] ??= new Map();
const transient = (state: Metric["state"]) =>
  state === "loading" || state === "waiting" || state === "error" || state === "rate-limited";

const keepPrevious = (state: Metric["state"], sameSession: boolean) =>
  transient(state) || (sameSession && state === "no-records");

function withPrevious(snapshot: SessionSnapshot, previous: Retained, sameSession = false): SessionSnapshot {
  const metrics = { ...snapshot.metrics };
  for (const id of sessionMetricIds) {
    if (id === "ttft" || id === "tps") continue;
    const prior = previous.metrics[id];
    if (keepPrevious(metrics[id].state, sameSession) && prior)
      metrics[id] = { ...prior, state: "stale" };
  }
  const pair = ["ttft", "tps"] as const;
  const requestId = metrics.ttft.requestId;
  const complete = requestId !== undefined && metrics.tps.requestId === requestId &&
    pair.every(id => "value" in metrics[id]);
  const mayRetain = pair.every(id => keepPrevious(metrics[id].state, sameSession) ||
    "value" in metrics[id]);
  if (!complete && mayRetain && pair.every(id => previous.metrics[id])) {
    for (const id of pair) metrics[id] = { ...previous.metrics[id]!, state: "stale" };
  } else if (!complete) {
    for (const id of pair) if ("value" in metrics[id]) metrics[id] = { state: "no-records", source: metrics[id].source };
  }
  return { ...snapshot, metrics,
    fixture: snapshot.fixture || previous.fixture === true,
    ...(snapshot.activeTaskDirectory === undefined && previous.task !== undefined && { activeTaskDirectory: previous.task }) };
}

export function createSession(read: () => Promise<SessionSnapshot>, clock = Date.now, binding?: string) {
  const remembered = binding === undefined ? undefined : recentSessions.get(binding);
  let trusted: Retained = { ...remembered, metrics: { ...remembered?.metrics } };
  let current = withPrevious(sessionSnapshot(emptySnapshot("loading")), trusted);
  const listeners = new Set<() => void>();
  let readers = 0;
  let generation = 0;
  let nextReadAt = 0;
  let inFlight: Promise<void> | undefined;
  let resumeAfterRead = false;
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
    const sameSession = Boolean(trusted.fixture) === snapshot.fixture;
    for (const id of sessionMetricIds) {
      if (id === "ttft" || id === "tps") continue;
      const reading = snapshot.metrics[id];
      if ("value" in reading) trusted.metrics[id] = reading;
      else if (!keepPrevious(reading.state, sameSession)) delete trusted.metrics[id];
    }
    const pair = ["ttft", "tps"] as const;
    const requestId = snapshot.metrics.ttft.requestId;
    const complete = requestId !== undefined && snapshot.metrics.tps.requestId === requestId &&
      pair.every(id => "value" in snapshot.metrics[id]);
    if (complete) {
      for (const id of pair) trusted.metrics[id] = snapshot.metrics[id] as Extract<Metric, { value: unknown }>;
    } else if (pair.some(id => !keepPrevious(snapshot.metrics[id].state, sameSession) &&
        !("value" in snapshot.metrics[id]))) {
      for (const id of pair) delete trusted.metrics[id];
    }
    if (snapshot.activeTaskDirectory !== undefined) trusted.task = snapshot.activeTaskDirectory;
    if (snapshot.fixture || Object.values(snapshot.metrics).some(reading => "value" in reading)) trusted.fixture = snapshot.fixture;
    if (!Object.keys(trusted.metrics).length && trusted.task === undefined) delete trusted.fixture;
    current = withPrevious(snapshot, trusted, sameSession);
    if (binding !== undefined) {
      recentSessions.delete(binding);
      if (Object.keys(trusted.metrics).length || trusted.task !== undefined)
        recentSessions.set(binding, { ...trusted, metrics: { ...trusted.metrics } });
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
    if (inFlight) {
      resumeAfterRead = true;
      return;
    }
    if (!inFlight) {
      nextReadAt = 0;
      void refresh(true);
    }
  }

  function refresh(automatic = false): Promise<void> {
    if (inFlight) return inFlight;
    if (disposed || !connected || (automatic && (!visible() || clock() < nextReadAt))) return Promise.resolve();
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
        if (resumeAfterRead) {
          resumeAfterRead = false;
          resume();
        }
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
        resumeAfterRead = false;
        current = withPrevious(sessionSnapshot(emptySnapshot("error")), trusted);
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
      if (binding !== nextBinding || nextBinding === undefined) inFlight = undefined;
      if (binding !== undefined) recentSessions.delete(binding);
      generation += 1;
      nextReadAt = 0;
      failures = 0;
      settleAt = undefined;
      current = sessionSnapshot(emptySnapshot("loading"));
      binding = nextBinding;
      if (binding !== undefined) recentSessions.delete(binding);
      trusted = { metrics: {} };
      if (visible()) resume();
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
