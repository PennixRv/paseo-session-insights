import { emptySnapshot, sessionMetricIds, sessionSnapshot, type Metric, type SessionMetricId, type SessionSnapshot } from "../shared/metrics.ts";

const refreshInterval = 15_000;
const settleDelay = 5_000;
const retryDelays = [2_000, 4_000, 8_000];
type Retained = {
  metrics: Partial<Record<SessionMetricId, Extract<Metric, { value: unknown }>>>;
  task?: SessionSnapshot["activeTaskDirectory"];
  title?: string | null;
  fixture?: boolean;
};
export type SessionDisplay = SessionSnapshot & {
  activeTaskDirectoryStale?: true;
  workspaceTitle?: string | null;
  workspaceTitleStale?: true;
};
const sessionKey = Symbol.for("paseo-session-insights/session-cache/v5");
const app = globalThis as typeof globalThis & { [sessionKey]?: Map<string, Retained> };
const recentSessions = app[sessionKey] ??= new Map();
const transient = (state: Metric["state"]) =>
  state === "loading" || state === "waiting" || state === "error" || state === "rate-limited";

const keepPrevious = (state: Metric["state"], sameSession: boolean) =>
  transient(state) || (sameSession && state === "no-records");

function withPrevious(snapshot: SessionDisplay, previous: Retained, sameSession = false,
  transition?: Retained): SessionDisplay {
  const metrics = { ...snapshot.metrics };
  let retainedFixture = false;
  for (const id of sessionMetricIds) {
    if (id === "ttft" || id === "tps") continue;
    const cached = previous.metrics[id];
    const own = metrics[id].sourceBinding !== undefined && cached?.sourceBinding !== metrics[id].sourceBinding
      ? undefined : cached;
    const prior = own ?? (transient(metrics[id].state) ? transition?.metrics[id] : undefined);
    if (keepPrevious(metrics[id].state, sameSession) && prior) {
      metrics[id] = { ...prior, state: "stale" };
      retainedFixture ||= (own ? previous.fixture : transition?.fixture) === true;
    }
  }
  const pair = ["ttft", "tps"] as const;
  const requestId = metrics.ttft.requestId;
  const complete = requestId !== undefined && metrics.tps.requestId === requestId &&
    pair.every(id => "value" in metrics[id]);
  const ownPair = pair.every(id => previous.metrics[id] && (metrics[id].sourceBinding === undefined ||
    metrics[id].sourceBinding === previous.metrics[id]?.sourceBinding));
  const priorPair = ownPair ? previous : transition;
  const mayRetain = pair.every(id => keepPrevious(metrics[id].state, sameSession && ownPair) ||
    "value" in metrics[id]);
  if (!complete && mayRetain && priorPair?.metrics.ttft && priorPair.metrics.tps) {
    metrics.ttft = { ...priorPair.metrics.ttft, state: "stale" };
    metrics.tps = { ...priorPair.metrics.tps, state: "stale" };
    retainedFixture ||= priorPair?.fixture === true;
  } else if (!complete) {
    for (const id of pair) if ("value" in metrics[id]) metrics[id] = { state: "no-records", source: metrics[id].source };
  }
  const denied = sessionMetricIds.every(id =>
    snapshot.metrics[id].state === "unlinked" || snapshot.metrics[id].state === "forbidden");
  const task = previous.task !== undefined ? previous.task : transition?.task;
  const title = previous.title !== undefined ? previous.title : transition?.title;
  return { ...snapshot, metrics, fixture: snapshot.fixture || retainedFixture,
    ...(snapshot.activeTaskDirectory === undefined && task !== undefined &&
      { activeTaskDirectory: task, activeTaskDirectoryStale: true as const }),
    ...(snapshot.workspaceTitle === undefined && title !== undefined &&
      { workspaceTitle: title, workspaceTitleStale: true as const }),
    ...(denied && { activeTaskDirectory: null, activeTaskDirectoryStale: undefined,
      workspaceTitle: null, workspaceTitleStale: undefined }) };
}

export function retainSessionDisplay(snapshot: SessionDisplay, previous: SessionDisplay): SessionDisplay {
  const metrics = Object.fromEntries(
    Object.entries(previous.metrics).filter(([, value]) => "value" in value)) as Retained["metrics"];
  return withPrevious(snapshot, { metrics: {} }, false,
    { metrics, task: previous.activeTaskDirectory, title: previous.workspaceTitle, fixture: previous.fixture });
}

export function createSessionDisplay() {
  type Sources = Partial<Record<SessionMetricId | "task" | "title", InsightSession>>;
  let frame: { session?: InsightSession; input: SessionDisplay; title?: string | null;
    display: SessionDisplay; sources: Sources } | undefined;
  const displayFrame = (session: InsightSession | undefined, snapshot: SessionDisplay, title?: string | null) => {
    if (frame?.session && !frame.session.status().linked) frame = undefined;
    let previous = frame?.display;
    const sources = { ...frame?.sources };
    let revoked = false;
    for (const key of Object.keys(sources) as (keyof Sources)[]) {
      if (sources[key]?.status().linked !== false || !previous) continue;
      previous = { ...previous, metrics: { ...previous.metrics } };
      if (key === "task") {
        previous.activeTaskDirectory = undefined;
        previous.activeTaskDirectoryStale = undefined;
      } else if (key === "title") {
        previous.workspaceTitle = undefined;
        previous.workspaceTitleStale = undefined;
      } else previous.metrics[key] = { state: "loading" };
      delete sources[key];
      revoked = true;
    }
    if (frame?.input !== snapshot || frame.session !== session || frame.title !== title || revoked) {
      const { workspaceTitleStale: _staleTitle, ...fresh } = snapshot;
      const input = title === undefined
        ? { ...snapshot, ...(snapshot.workspaceTitle !== undefined && { workspaceTitleStale: true as const }) }
        : { ...fresh, workspaceTitle: title };
      const display = previous ? retainSessionDisplay(input, previous) : input;
      const nextSources: Sources = {};
      for (const id of sessionMetricIds) {
        if ("value" in display.metrics[id])
          nextSources[id] = display.metrics[id] === input.metrics[id] ? session : sources[id];
      }
      if (display.activeTaskDirectory != null)
        nextSources.task = input.activeTaskDirectory === undefined ? sources.task : session;
      if (display.workspaceTitle != null)
        nextSources.title = input.workspaceTitle === undefined ? sources.title : session;
      frame = { session, input: snapshot, title, display, sources: nextSources };
    }
    return frame.display;
  };
  return Object.assign(displayFrame, {
    sources: () => [...new Set(Object.values(frame?.sources ?? {}))],
  });
}

export function createSession(read: () => Promise<SessionSnapshot>, clock = Date.now, binding?: string) {
  const remembered = binding === undefined ? undefined : recentSessions.get(binding);
  let trusted: Retained = { ...remembered, metrics: { ...remembered?.metrics } };
  let transition: Retained | undefined;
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
  let linked = true;
  let settleAt: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status = { running, reading: false, connected, linked };

  function notify() {
    status = { running, reading: !!inFlight, connected, linked };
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
    if (["cost", "ttft", "tps"].some(id => {
      const metric = snapshot.metrics[id as SessionMetricId];
      return metric.sourceBinding !== undefined && metric.sourceBinding !== trusted.metrics[id as SessionMetricId]?.sourceBinding;
    })) {
      transition = { metrics: { ...transition?.metrics, ...trusted.metrics }, task: trusted.task, fixture: trusted.fixture };
      for (const id of ["cost", "ttft", "tps"] as const) {
        if (snapshot.metrics[id].sourceBinding !== undefined &&
            snapshot.metrics[id].sourceBinding !== trusted.metrics[id]?.sourceBinding) delete trusted.metrics[id];
      }
    }
    if (sessionMetricIds.every(id => snapshot.metrics[id].state === "unlinked" || snapshot.metrics[id].state === "forbidden")) {
      linked = false;
      trusted = { metrics: {} };
      transition = undefined;
    } else if (sessionMetricIds.some(id => "value" in snapshot.metrics[id] || snapshot.metrics[id].state === "no-records")) linked = true;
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
    if (linked && snapshot.activeTaskDirectory !== undefined) trusted.task = snapshot.activeTaskDirectory;
    if (snapshot.fixture || Object.values(snapshot.metrics).some(reading => "value" in reading)) trusted.fixture = snapshot.fixture;
    if (!Object.keys(trusted.metrics).length && trusted.task === undefined) delete trusted.fixture;
    current = withPrevious(snapshot, trusted, sameSession, transition);
    if (binding !== undefined) {
      recentSessions.delete(binding);
      if (Object.keys(trusted.metrics).length || trusted.task !== undefined || trusted.title !== undefined)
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
    setWorkspaceTitle(title: string | null) {
      if (disposed || !linked || trusted.title === title) return;
      trusted.title = title;
      current = { ...current, workspaceTitle: title, workspaceTitleStale: undefined };
      if (binding !== undefined) recentSessions.set(binding, { ...trusted, metrics: { ...trusted.metrics } });
      if (recentSessions.size > 128) recentSessions.delete(recentSessions.keys().next().value!);
      notify();
    },
    setRunning(active: boolean) {
      if (running === active) return;
      running = active;
      settleAt = !active ? clock() + settleDelay : undefined;
      if (active && visible()) {
        if (inFlight) resumeAfterRead = true;
        else void refresh(true);
      }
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
        current = withPrevious(sessionSnapshot(emptySnapshot("error")), trusted, false, transition);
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
      const previous: Retained = {
        metrics: {}, task: current.activeTaskDirectory, title: current.workspaceTitle, fixture: current.fixture,
      };
      for (const id of sessionMetricIds) {
        const metric = current.metrics[id];
        if ("value" in metric) previous.metrics[id] = metric;
      }
      if (binding !== nextBinding || nextBinding === undefined) inFlight = undefined;
      generation += 1;
      resumeAfterRead = false;
      nextReadAt = 0;
      failures = 0;
      settleAt = undefined;
      binding = nextBinding;
      const remembered = binding === undefined ? undefined : recentSessions.get(binding);
      trusted = { ...remembered, metrics: { ...remembered?.metrics } };
      transition = remembered ? undefined : previous;
      linked = true;
      current = withPrevious(sessionSnapshot(emptySnapshot("loading")), trusted, false, transition);
      if (visible()) resume();
      schedule();
      notify();
    },
    dispose(forget = false) {
      if (forget && binding !== undefined) recentSessions.delete(binding);
      if (forget) {
        linked = false;
        current = withPrevious(sessionSnapshot(emptySnapshot("unlinked")), { metrics: {} });
        notify();
      }
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
export type InsightSession = ReturnType<typeof createSession>;
