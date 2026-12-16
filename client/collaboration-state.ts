import { unavailableCollaboration, type Collaboration } from "../shared/collaboration.ts";
import { collaborationPill } from "./collaboration-presentation.ts";

const cacheKey = Symbol.for("paseo-session-insights/collaboration-activity/v1");
const app = globalThis as typeof globalThis & { [cacheKey]?: Map<string, Collaboration> };
const recentActivity = app[cacheKey] ??= new Map<string, Collaboration>();

export function observeCollaboration(thread: string, load: () => Promise<Collaboration>, interval = 5000,
  binding?: string, kind?: "delegation" | "teamwork") {
  type Reading = { value?: Collaboration; railFallback?: Collaboration; stale: boolean; refreshing?: true };
  const remembered = binding === undefined ? undefined : recentActivity.get(binding);
  let reading: Reading = remembered ? { value: remembered, stale: true, refreshing: true } : { stale: false };
  let pending: Promise<Reading> | undefined;
  let resumePending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let visible = 0;
  let foreground = true;
  let disposed = false;
  const listeners = new Set<() => void>();

  function set(value: Reading) {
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
        set({ value: unavailableCollaboration(thread), stale: true });
      } else if (kind && value[kind].coverage === "unavailable" &&
          !(kind === "delegation" && (value.delegation.controllerVerified === true ||
            value.delegation.controller !== null) &&
            value.delegation.controller !== reading.value?.delegation.controller)) {
        set({ value: reading.value ?? value, railFallback: reading.railFallback, stale: true });
      } else {
        const previous = reading.railFallback ?? reading.value;
        // A partial empty read cannot settle an active rail; keep the panel on the new read.
        const railFallback = kind && value[kind].coverage === "partial" &&
          (kind !== "delegation" || value.delegation.controller === previous?.delegation.controller) &&
          !collaborationPill(kind, value, false, true) && collaborationPill(kind, previous, false, true)
          ? previous : undefined;
        if (binding !== undefined) {
          recentActivity.delete(binding);
          // Only counts survive a remount; never restore a conversation address or history row.
          const railValue = railFallback ?? value;
          recentActivity.set(binding, {
            ...railValue, delegation: { ...railValue.delegation, rows: [] }, teamwork: { ...railValue.teamwork, rows: [], history: undefined },
          });
          if (recentActivity.size > 128) recentActivity.delete(recentActivity.keys().next().value!);
        }
        set({ value, railFallback, stale: false });
      }
      return reading;
    }).catch(() => {
      if (!disposed && generation === expected)
        set({ value: reading.value ?? unavailableCollaboration(thread), railFallback: reading.railFallback, stale: true });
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
