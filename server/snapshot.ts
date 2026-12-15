import { emptySnapshot, snapshotSchema, type Snapshot, type Target } from "../shared/metrics.ts";

export type Subject = Target & {
  serverId: string;
  threadId: string | null;
  workspaceRoot: string | null;
};
type ReadSources = (subject: Subject, includeTeamwork: boolean) => Promise<Snapshot>;
type ResolveSubject = (target: Target) => Promise<Subject | null>;

function key(subject: Subject): string {
  return JSON.stringify([subject.serverId, subject.workspaceId, subject.agentId, subject.threadId, subject.workspaceRoot]);
}

export function createSnapshotHandler(readSources: ReadSources) {
  const scopes = new WeakMap<object, {
    resolving: Map<string, Promise<Subject | null>>;
    active: Map<string, Promise<Snapshot>>;
  }>();
  let activeCount = 0;
  let stopped = false;
  return {
    stop() {
      stopped = true;
    },
    async read(target: Target, resolve: ResolveSubject, scope: object = resolve, includeTeamwork = true,
      expectedThreadId?: string | null): Promise<Snapshot> {
      if (stopped) return emptySnapshot("error");
      try {
        let state = scopes.get(scope);
        if (!state) {
          state = { resolving: new Map(), active: new Map() };
          scopes.set(scope, state);
        }
        const { resolving, active } = state;
        const targetId = JSON.stringify([target.workspaceId, target.agentId]);
        let pending = resolving.get(targetId);
        if (!pending) {
          pending = resolve(target).finally(() => resolving.delete(targetId));
          resolving.set(targetId, pending);
        }
        const initial = await pending;
        if (!initial || (expectedThreadId !== undefined && initial.threadId !== expectedThreadId))
          return emptySnapshot("unlinked");
        if (stopped) return emptySnapshot("error");
        const initialBinding = key(initial);
        const id = `${includeTeamwork}:${initialBinding}`;
        let promise = active.get(id);
        if (!promise) {
          if (activeCount >= 8) return emptySnapshot("rate-limited");
          promise = readSources(initial, includeTeamwork).then(async value => {
            const result = snapshotSchema.parse(value);
            if (stopped) return emptySnapshot("unlinked");
            const final = await resolve(target);
            return !stopped && final && initialBinding === key(final) ? result : emptySnapshot("unlinked");
          }).finally(() => {
            active.delete(id);
            activeCount--;
          });
          activeCount++;
          active.set(id, promise);
        }
        return await promise;
      } catch {
        return emptySnapshot("error");
      }
    },
  };
}
