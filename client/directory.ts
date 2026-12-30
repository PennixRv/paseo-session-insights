import type { PluginClientContext } from "@getpaseo/plugin/client";

type Agents = PluginClientContext["paseo"]["agents"];
type Page = Awaited<ReturnType<Agents["list"]>>;
type Agent = Page["entries"][number]["agent"];
type Update = { kind: "upsert"; agent: Agent } | { kind: "remove"; agentId: string };

export function observeAgentDirectory(agents: Agents, signal: AbortSignal,
  snapshot: (agents: Agent[]) => void, update: (change: Update) => void, error: () => void, loading: () => void) {
  const lifetime = new AbortController();
  const scoped = AbortSignal.any([signal, lifetime.signal]);
  let subscription: Page["subscription"];
  let unsubscribe: (() => void) | undefined;
  let generation = 0;
  let queued: Update[] | undefined;
  const fail = () => {
    if (!scoped.aborted) error();
  };
  async function collect(first: Page) {
    const expected = ++generation;
    const changes: Update[] = [];
    queued = changes;
    const found = new Map<string, Agent>();
    const cursors = new Set<string>();
    let page = first;
    while (!scoped.aborted && expected === generation) {
      for (const { agent } of page.entries) {
        if (found.has(agent.id)) throw Error("Agent directory changed during pagination");
        found.set(agent.id, agent);
      }
      if (!page.pageInfo.hasMore) {
        if (page.pageInfo.nextCursor !== null) throw Error("Agent directory cursor is inconsistent");
        for (const change of changes) {
          if (change.kind === "upsert") found.set(change.agent.id, change.agent);
          else found.delete(change.agentId);
        }
        queued = undefined;
        snapshot([...found.values()]);
        return;
      }
      const cursor = page.pageInfo.nextCursor;
      if (!cursor || cursors.has(cursor)) throw Error("Agent directory cursor did not advance");
      cursors.add(cursor);
      page = await agents.list({
        includeBackground: true, sort: [{ key: "created_at", direction: "asc" }],
        page: { limit: 100, cursor }, signal: scoped,
      });
    }
  }
  void agents.list({
    includeBackground: true, sort: [{ key: "created_at", direction: "asc" }],
    page: { limit: 100 }, subscribe: {}, signal: scoped,
  }).then(result => {
    subscription = result.subscription;
    if (scoped.aborted) { void subscription?.release().catch(() => {}); return; }
    if (!subscription) throw Error("Agent directory subscription is missing");
    unsubscribe = subscription.subscribe({
      snapshot: first => {
        const expected = generation + 1;
        loading();
        void collect(first).catch(() => { if (generation === expected) fail(); });
      },
      update: message => {
        if (scoped.aborted || message.type !== "agent_update") return;
        const change = message.payload;
        if (change.kind !== "upsert" && change.kind !== "remove") return;
        if (queued) queued.push(change);
        else update(change);
      },
      error: fail,
    });
  }).catch(fail);
  return () => {
    lifetime.abort();
    generation++;
    unsubscribe?.();
    void subscription?.release().catch(() => {});
  };
}
