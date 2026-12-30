import type { CopilotReading } from "../shared/copilot.ts";

const refreshInterval = 60_000;

export function createCopilotView(read: () => Promise<CopilotReading>, clock = Date.now) {
  const listeners = new Set<() => void>();
  let reading: CopilotReading | undefined;
  let pending: Promise<void> | undefined;
  let nextRead = 0;
  let disposed = false;
  let expired: { value: CopilotReading; display: CopilotReading } | undefined;
  function snapshot() {
    if (reading?.state === "enabled" && reading.quota?.resetAt !== undefined && reading.quota.resetAt <= clock()) {
      if (expired?.value !== reading) expired = { value: reading,
        display: { ...reading, quotaStale: true, usageStale: Boolean(reading.usage) } };
      return expired.display;
    }
    return reading;
  }
  function notify() {
    snapshot();
    for (const listener of listeners) listener();
  }
  return {
    snapshot,
    notify,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refreshDelay: () => disposed ? Infinity : Math.max(0, nextRead - clock()),
    expiryDelay: () => reading?.state === "enabled" && reading.quota?.resetAt !== undefined && reading.quota.resetAt > clock()
      ? reading.quota.resetAt - clock() : Infinity,
    refresh() {
      if (disposed || clock() < nextRead) return Promise.resolve();
      return pending ??= read().then(next => {
        if (!disposed) reading = next;
      }, () => {
        const retained = snapshot();
        if (!disposed && retained?.state === "enabled") reading = {
          ...retained, quotaStale: Boolean(retained.quota), usageStale: Boolean(retained.usage),
        };
      }).finally(() => {
        pending = undefined;
        nextRead = clock() + refreshInterval;
        notify();
      });
    },
    dispose() {
      disposed = true;
      listeners.clear();
      reading = undefined;
    },
  };
}

export type CopilotView = ReturnType<typeof createCopilotView>;
