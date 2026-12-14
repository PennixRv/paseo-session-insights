import { unavailableCollaboration, type Collaboration } from "../shared/collaboration.ts";

export function observeCollaboration(thread: string, load: () => Promise<Collaboration>, interval = 5000) {
  type Reading = { value?: Collaboration; stale: boolean };
  let reading: Reading = { stale: false };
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
    const request = Promise.resolve().then(load).then(value => {
      if (disposed || generation !== expected) return { stale: true };
      if (value.thread === null) {
        // The server cannot attest ownership; do not keep an old conversation actionable.
        set({ value: unavailableCollaboration(thread), stale: true });
      } else if (value.thread !== thread) set({ stale: true });
      else set({ value, stale: false });
      return reading;
    }).catch(() => {
      if (!disposed && generation === expected) set({ value: reading.value ?? unavailableCollaboration(thread), stale: true });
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
    set({ stale: true });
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
    dispose() {
      disposed = true;
      clearTimeout(timer);
      listeners.clear();
    },
  };
}
