import { emptySnapshot, snapshotSchema, type Snapshot, type Target } from "../shared/metrics.ts";

export type Subject = Target & {
  serverId: string;
  threadId: string | null;
  workspaceRoot: string | null;
};
type ReadSources = (subject: Subject, includeTeamwork: boolean, signal: AbortSignal) => Promise<Snapshot>;
type ResolveSubject = (target: Target) => Promise<Subject | null>;
// Bound the whole read to the native session RPC cutoff, not one deadline per stage.
const readDeadlineMs = 60_000;

function key(subject: Subject): string {
  return JSON.stringify([subject.serverId, subject.workspaceId, subject.agentId, subject.threadId, subject.workspaceRoot]);
}

export function createSnapshotHandler(readSources: ReadSources) {
  const scopes = new WeakMap<object, Map<string, Promise<Snapshot>>>();
  const controllers = new Set<AbortController>();
  let activeCount = 0;
  let stopped = false;
  return {
    stop() {
      stopped = true;
      for (const controller of controllers) controller.abort();
    },
    async read(target: Target, resolve: ResolveSubject, scope: object = resolve, includeTeamwork = true,
      expectedThreadId?: string | null): Promise<Snapshot> {
      if (stopped) return emptySnapshot("error");
      try {
        let state = scopes.get(scope);
        if (!state) {
          state = new Map();
          scopes.set(scope, state);
        }
        const id = `${includeTeamwork}:${JSON.stringify([target.workspaceId, target.agentId])}:${expectedThreadId === undefined ? "unspecified" : JSON.stringify(expectedThreadId)}`;
        let promise = state.get(id);
        if (!promise) {
          if (activeCount >= 8) return emptySnapshot("rate-limited");
          const controller = new AbortController();
          controllers.add(controller);
          const timer = setTimeout(() => controller.abort(), readDeadlineMs);
          const aborted = new Promise<never>((_, reject) => {
            controller.signal.addEventListener("abort", () => reject(Error("snapshot read stopped")), { once: true });
          });
          const read = Promise.resolve().then(async () => {
            if (controller.signal.aborted) return emptySnapshot("error");
            const initial = await resolve(target);
            if (!initial || (expectedThreadId !== undefined && initial.threadId !== expectedThreadId))
              return emptySnapshot("unlinked");
            if (controller.signal.aborted) return emptySnapshot("error");
            const initialBinding = key(initial);
            const result = snapshotSchema.parse(await readSources(initial, includeTeamwork, controller.signal));
            if (controller.signal.aborted) return emptySnapshot("unlinked");
            const final = await resolve(target);
            return !controller.signal.aborted && final && initialBinding === key(final) ? result : emptySnapshot("unlinked");
          });
          promise = Promise.race([read, aborted]).finally(() => {
            clearTimeout(timer);
            controllers.delete(controller);
            state.delete(id);
            activeCount--;
          });
          activeCount++;
          state.set(id, promise);
        }
        return await promise;
      } catch {
        return emptySnapshot("error");
      }
    },
  };
}
