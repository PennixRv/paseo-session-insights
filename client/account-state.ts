import type { AccountSnapshot } from "../shared/account.ts";

const refreshMs = 60_000;
const slots = ["quota", "subscription", "today", "week", "month"] as const;
type Slot = typeof slots[number];
type UsagePeriod = Extract<Slot, "today" | "week" | "month">;
type WireEnabled = Extract<AccountSnapshot, { state: "enabled" }>;
type Enabled = WireEnabled & { retainedCache?: Partial<Record<UsagePeriod, true>> };
export type AccountDisplay = Exclude<AccountSnapshot, WireEnabled> | Enabled;
type Read = (statusOnly: boolean) => Promise<AccountSnapshot>;
type Reading = {
  value?: AccountDisplay;
  checkedAt: number;
  observedAt: number;
  showAccount: boolean;
  members: number;
  slotAt?: Partial<Record<Slot, number>>;
  pending?: Promise<void>;
};
const available: AccountSnapshot = { state: "available" };
const blank = (): Reading => ({ checkedAt: -Infinity, observedAt: -Infinity, showAccount: false, members: 0 });
const shanghaiDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

function displayReading(value: Enabled, stale: boolean, reset: boolean, dayChanged: boolean): Enabled {
  return {
    ...value,
    quota: stale || reset ? { state: "stale", data: value.quota.data && {
      ...value.quota.data, window: reset ? null : value.quota.data.window,
    } } : value.quota,
    subscription: stale ? { ...value.subscription, state: "stale" } : value.subscription,
    today: stale || dayChanged ? { state: "stale", data: dayChanged ? undefined : value.today.data } : value.today,
    week: stale || dayChanged ? { state: "stale", data: dayChanged ? undefined : value.week.data } : value.week,
    month: value.month && (stale || dayChanged ? { state: "stale", data: dayChanged ? undefined : value.month.data } : value.month),
  };
}

export function createAccountCache(clock = Date.now) {
  const accounts = new Map<string, Reading>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };

  return {
    attach(read: Read) {
      const local = blank();
      let binding: string | undefined;
      let reading = local;
      let disposed = false;
      let verifiedAt = -Infinity;
      let failedAt = -Infinity;
      let pending: Promise<void> | undefined;
      let checking: Promise<AccountDisplay | undefined> | undefined;
      let projection: { value: Enabled; stale: boolean; reset: boolean; dayChanged: boolean; snapshot: Enabled } | undefined;
      const snapshot = (): AccountDisplay | undefined => {
        if (disposed) return undefined;
        const value = reading.value ?? local.value;
        if (value?.state !== "enabled") return value;
        const now = clock();
        const reset = now >= (value.quota.data?.window?.resetAt ?? Infinity) * 1000;
        const dayChanged = value.observedAt !== undefined && shanghaiDay.format(value.observedAt) !== shanghaiDay.format(now);
        const stale = now >= reading.observedAt + refreshMs || failedAt >= reading.observedAt;
        if (!stale && !reset && !dayChanged) return value;
        // The external store must return the same object until the visible state changes.
        if (projection?.value !== value || projection.stale !== stale || projection.reset !== reset ||
            projection.dayChanged !== dayChanged) {
          projection = { value, stale, reset, dayChanged, snapshot: displayReading(value, stale, reset, dayChanged) };
        }
        return projection.snapshot;
      };
      function rebind(next: string | undefined) {
        if (binding === next) return;
        if (binding) reading.members--;
        for (const [key, previous] of accounts) {
          if (previous.members === 0 && previous.value?.state !== "enabled") accounts.delete(key);
        }
        binding = next;
        reading = local;
        local.value = undefined;
        if (binding) {
          reading = accounts.get(binding) ?? blank();
          reading.members++;
          accounts.delete(binding);
          accounts.set(binding, reading);
          for (const [key, previous] of accounts) {
            if (accounts.size <= 128) break;
            if (previous.members === 0) accounts.delete(key);
          }
        }
      }
      function apply(next: AccountSnapshot) {
        if (disposed) return;
        const now = clock();
        if (next.state === "error") {
          failedAt = now;
          if (reading.value?.state !== "enabled") local.value = next;
          notify();
          return;
        }
        const nextBinding = "binding" in next ? next.binding : undefined;
        if (binding && binding !== nextBinding && reading.members === 1) {
          reading.value = undefined;
          reading.observedAt = -Infinity;
        }
        const canRetain = binding !== undefined && binding === nextBinding;
        rebind(nextBinding);
        verifiedAt = now;
        if (next.state === "available") {
          if (local.value?.state !== "error" && reading.value?.state !== "enabled") local.value = available;
        } else if (next.state !== "enabled" || reading.value?.state !== "forbidden" ||
            now >= reading.checkedAt + refreshMs) {
          const previous = reading.value;
          const timestamps = reading.slotAt;
          if (next.state === "enabled") {
            const fresh: Partial<Record<Slot, number>> = {};
            const retainedCache: Partial<Record<UsagePeriod, true>> = {};
            const sourceAt = next.observedAt ?? now;
            function retain<K extends Slot>(key: K) {
              const value = next.state === "enabled" ? next[key] : undefined;
              if (value?.data !== undefined) {
                if (value.state === "ready") fresh[key] = sourceAt;
                return value;
              }
              const prior = previous?.state === "enabled" ? previous[key] : undefined;
              const at = timestamps?.[key];
              const usage = key === "today" || key === "week" || key === "month";
              if (canRetain && value?.state !== "ready" && prior?.data !== undefined &&
                  (!usage || at !== undefined && shanghaiDay.format(at) === shanghaiDay.format(now))) {
                if (at !== undefined) fresh[key] = at;
                return { ...prior, state: "stale" as const };
              }
              return value;
            }
            const previousWindow = previous?.state === "enabled" ? previous.quota.data?.window : undefined;
            const previousQuota = canRetain && next.quota.state !== "ready" &&
              !next.quota.data?.window && previousWindow && previousWindow.resetAt * 1000 > now;
            const quota = previousQuota ? {
              state: "stale" as const,
              data: { window: previousWindow, cards: next.quota.data?.cards ?? null },
            } : next.quota;
            const subscription = retain("subscription")!;
            function retainUsage(period: UsagePeriod) {
              const slot = retain(period);
              const prior = previous?.state === "enabled" ? previous[period]?.data?.cache : undefined;
              const at = timestamps?.[period];
              if (!canRetain || !slot?.data || prior == null || at === undefined ||
                  shanghaiDay.format(at) !== shanghaiDay.format(sourceAt)) return slot;
              if (slot.data.cache === null) {
                retainedCache[period] = true;
                return { ...slot, data: { ...slot.data, cache: prior } };
              }
              return slot;
            }
            const today = retainUsage("today")!, week = retainUsage("week")!, month = retainUsage("month");
            reading.value = quota === next.quota && subscription === next.subscription && today === next.today &&
              week === next.week && month === next.month ? next : { ...next, quota,
                quotaObservedAt: previousQuota && previous?.state === "enabled" ? previous.quotaObservedAt : next.quotaObservedAt,
                subscription, today, week, month, retainedCache };
            reading.slotAt = fresh;
          } else {
            reading.value = next;
            reading.slotAt = undefined;
          }
          failedAt = -Infinity;
          reading.checkedAt = now;
          reading.observedAt = next.state === "enabled" ? now : -Infinity;
        }
        notify();
      }
      async function load(statusOnly: boolean) {
        try {
          apply(await read(statusOnly));
        } catch {
          apply({ state: "error" });
        }
      }
      function probe() {
        if (disposed) return Promise.resolve();
        if (checking) return checking.then(() => {});
        return pending ??= load(true).finally(() => { pending = undefined; });
      }
      return {
        snapshot,
        quota() {
          if (disposed || reading.value?.state !== "enabled") return undefined;
          // A previous reading still describes this window after the account overview has expired.
          const window = reading.value.quota.data?.window;
          return window && clock() < window.resetAt * 1000 ? window : undefined;
        },
        subscribe(listener: () => void) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        get showAccount() { return reading.showAccount; },
        set showAccount(value: boolean) {
          reading.showAccount = value;
          notify();
        },
        probe,
        refreshDelay: () => {
          if (reading.value?.state !== "enabled") return refreshMs;
          const now = clock();
          const nextRead = Math.max(reading.checkedAt, failedAt) + refreshMs;
          const reset = (reading.value.quota.data?.window?.resetAt ?? Infinity) * 1000;
          return Math.min(nextRead > now ? nextRead - now : refreshMs,
            reset > now ? reset - now : Infinity);
        },
        expiryDelay: () => {
          if (reading.value?.state !== "enabled") return Infinity;
          const now = clock();
          const reset = (reading.value.quota.data?.window?.resetAt ?? Infinity) * 1000 - now;
          const expires = reading.observedAt + refreshMs - now;
          const day = shanghaiDay.format(now);
          const observed = reading.value.observedAt;
          const midnight = observed !== undefined && shanghaiDay.format(observed) === day ?
            Date.parse(`${day}T00:00:00+08:00`) + 86_400_000 - now : Infinity;
          return Math.min(expires > 0 ? expires : Infinity, reset > 0 ? reset : Infinity, midnight);
        },
        notify,
        refresh(statusOnly: boolean): Promise<AccountDisplay | undefined> {
          if (disposed) return Promise.resolve(undefined);
          if (statusOnly) {
            return (clock() < verifiedAt + refreshMs ? Promise.resolve() : probe()).then(snapshot);
          }
          return checking ??= (async () => {
            await pending;
            if (disposed) return;
            if (clock() < failedAt + refreshMs) return snapshot();
            if (clock() >= verifiedAt + refreshMs) {
              await load(true);
              if (clock() < failedAt + refreshMs) return snapshot();
            }
            if (disposed) return;
            if (clock() < reading.checkedAt + refreshMs &&
                (reading.value?.state === "enabled" || reading.value?.state === "forbidden")) {
              notify();
              return snapshot();
            }
            if (snapshot()?.state === "disabled" || snapshot()?.state === "missing-key") return snapshot();
            const joined = reading;
            if (joined.pending) {
              await joined.pending;
              if (disposed || joined === reading && clock() < reading.checkedAt + refreshMs) return snapshot();
            }
            const selected = reading;
            await (selected.pending ??= load(false).finally(() => { selected.pending = undefined; }));
            return snapshot();
          })().finally(() => { checking = undefined; });
        },
        dispose() {
          if (disposed) return;
          disposed = true;
          rebind(undefined);
          notify();
        },
      };
    },
  };
}

// Paseo evaluates one bundle per daemon. The binding shares readings only within this app runtime.
const cacheKey = Symbol.for("paseo-session-insights/account-cache/v4");
const app = globalThis as typeof globalThis & { [cacheKey]?: ReturnType<typeof createAccountCache> };
export const accountCache = app[cacheKey] ??= createAccountCache();
export type AccountView = ReturnType<typeof accountCache.attach>;
