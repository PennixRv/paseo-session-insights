import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

type ReadingView<T> = {
  subscribe(listener: () => void): () => void;
  snapshot(): T;
  notify(): void;
  refresh(statusOnly: boolean): Promise<unknown>;
  refreshDelay(): number;
  expiryDelay(): number;
};

export function useMetricReading<T>(view: ReadingView<T>, visible: boolean, enabled: boolean) {
  const reading = useSyncExternalStore(view.subscribe, view.snapshot);
  useEffect(() => observeReading(view, enabled, visible), [view, visible, enabled]);
  return reading;
}

const schedulers = new WeakMap<ReadingView<unknown>, (enabled: boolean, visible: boolean) => () => void>();

function observeReading(view: ReadingView<unknown>, enabled: boolean, visible: boolean) {
  let attach = schedulers.get(view);
  if (!attach) {
    const surfaces = new Map<object, "full" | "probe" | "retained">();
    let foreground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
    let nextRead = 0;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (!foreground || !surfaces.size) return;
      const refresh = !pending && [...surfaces.values()].some(mode => mode !== "retained");
      const delay = Math.min(view.expiryDelay(), refresh ? Math.max(0, nextRead - Date.now()) : Infinity);
      if (Number.isFinite(delay)) timer = setTimeout(tick, Math.min(delay, 2_147_483_647));
    };
    const tick = () => {
      const reads = [...surfaces.values()];
      if (!foreground || !reads.length) return;
      view.notify();
      if (view.refreshDelay() === 0) nextRead = 0;
      if (pending || Date.now() < nextRead || reads.every(mode => mode === "retained")) return;
      pending = true;
      void view.refresh(!reads.includes("full")).finally(() => {
        pending = false;
        nextRead = Date.now() + view.refreshDelay();
        schedule();
      });
    };
    const detach = view.subscribe(schedule);
    const app = AppState.addEventListener("change", state => {
      foreground = state === "active";
      nextRead = 0;
      schedule();
    });
    attach = (enabled, visible) => {
      const key = {};
      surfaces.set(key, enabled ? visible ? "full" : "probe" : "retained");
      if (enabled) nextRead = 0;
      schedule();
      return () => {
        surfaces.delete(key);
        schedule();
        if (!surfaces.size) {
          detach();
          app.remove();
          schedulers.delete(view);
        }
      };
    };
    schedulers.set(view, attach);
  }
  return attach(enabled, visible);
}
