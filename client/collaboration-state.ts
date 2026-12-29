import { unavailableCollaboration, type Collaboration } from "../shared/collaboration.ts";
import { activityCoverage, collaborationPill } from "./collaboration-presentation.ts";

const cacheKey = Symbol.for("paseo-session-insights/collaboration-activity/v2");
const app = globalThis as typeof globalThis & { [cacheKey]?: Map<string, Collaboration> };
const recentActivity = app[cacheKey] ??= new Map<string, Collaboration>();

export function observeCollaboration(thread: string, load: () => Promise<Collaboration>, interval = 5000,
  binding?: string, kind?: "delegation" | "teamwork") {
  type Reading = { value?: Collaboration; lastVerified?: Collaboration; stale: boolean; refreshing?: true; hadActivity?: boolean };
  const remembered = binding === undefined ? undefined : recentActivity.get(binding);
  let reading: Reading = remembered ? { lastVerified: remembered, stale: true, refreshing: true } : { stale: false };
  if (kind && remembered) reading.hadActivity = !!collaborationPill(kind, remembered, false, true);
  let pending: Promise<Reading> | undefined;
  let resumePending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let visible = 0;
  let foreground = true;
  let disposed = false;
  const listeners = new Set<() => void>();

  function set(value: Reading) {
    if (kind) {
      const current = value.value;
      value.hadActivity = !!collaborationPill(kind, current, false, true, value.hadActivity ?? reading.hadActivity);
    }
    reading = value;
    for (const listener of listeners) listener();
  }
  function schedule() {
    clearTimeout(timer);
    if (visible && foreground && !disposed && !pending) timer = setTimeout(() => { void refresh(); }, interval);
  }
  function refresh(): Promise<Reading> {
    if (pending) return pending;
    if (disposed || !foreground || !visible) return Promise.resolve({ stale: true });
    const expected = generation;
    const request = Promise.resolve().then(() =>
      disposed || generation !== expected || !visible || !foreground ? undefined : load(),
    ).then(value => {
      if (!value || disposed || generation !== expected) return { stale: true };
      if (value.thread !== thread) {
        if (binding !== undefined) recentActivity.delete(binding);
        set({ value: unavailableCollaboration(thread), stale: true, hadActivity: false });
      } else {
        let lastVerified = reading.lastVerified;
        if (kind === "delegation" &&
            (value.delegation.controllerVerified || value.delegation.controller !== null) &&
            value.delegation.controller !== lastVerified?.delegation.controller)
          lastVerified = undefined;
        const complete = kind ? activityCoverage(kind, value) === "complete"
          : value.delegation.coverage === "complete" || activityCoverage("teamwork", value) === "complete";
        if (complete) lastVerified = {
          ...value, delegation: { ...value.delegation, rows: [] },
          teamwork: { ...value.teamwork, rows: [], history: undefined },
        };
        if (binding !== undefined) {
          recentActivity.delete(binding);
          if (lastVerified) recentActivity.set(binding, lastVerified);
          if (recentActivity.size > 128) recentActivity.delete(recentActivity.keys().next().value!);
        }
        set({ value, lastVerified, stale: kind !== undefined && value[kind].coverage === "unavailable" });
      }
      return reading;
    }).catch(() => {
      if (!disposed && generation === expected)
        set({ value: unavailableCollaboration(thread), lastVerified: reading.lastVerified, stale: true });
      return { stale: true };
    }).finally(() => {
      if (pending === request) {
        pending = undefined;
        if (resumePending && visible && foreground && !disposed) {
          resumePending = false;
          void refresh();
        } else schedule();
      }
    });
    pending = request;
    set({ ...reading, refreshing: true });
    return request;
  }
  function resume() {
    if (!visible || !foreground) return;
    if (pending) resumePending = true;
    else void refresh();
  }
  function hide() {
    generation++;
    resumePending = false;
    clearTimeout(timer);
    set({ ...reading, stale: true, ...(reading.value ? { refreshing: true } : {}) });
  }
  return {
    get: () => reading,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    attach() {
      if (++visible === 1) resume();
      return () => {
        if (--visible === 0) hide();
      };
    },
    refresh,
    setForeground(value: boolean) {
      if (foreground === value) return;
      foreground = value;
      if (value) resume();
      else hide();
    },
    dispose(forget = true) {
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
      if (forget && binding !== undefined) recentActivity.delete(binding);
    },
  };
}
