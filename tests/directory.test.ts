import assert from "node:assert/strict";
import { test } from "node:test";
import { observeAgentDirectory } from "../client/directory.ts";

type Agents = Parameters<typeof observeAgentDirectory>[0];
type Page = Awaited<ReturnType<Agents["list"]>>;
type Agent = Page["entries"][number]["agent"];
const agent = (id: number, status = "idle") => ({ id: String(id), status }) as Agent;
const page = (start: number, length: number, cursor: string | null) => ({
  subscriptionId: "directory",
  entries: Array.from({ length }, (_, i) => ({ agent: agent(start + i) })),
  pageInfo: { nextCursor: cursor, prevCursor: null, hasMore: cursor !== null },
}) as Page & { subscriptionId: string };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function fixture(next: (cursor: string) => Promise<Page>) {
  let observer!: Parameters<NonNullable<Page["subscription"]>["subscribe"]>[0];
  let releases = 0;
  let unsubscribes = 0;
  const cursors: string[] = [];
  const agents = { list: async (options: { page?: { cursor?: string } }) => {
    if (options.page?.cursor) { cursors.push(options.page.cursor); return next(options.page.cursor); }
    return { ...page(0, 100, "one"), subscription: {
      subscribe(value: typeof observer) { observer = value; return () => { unsubscribes++; }; },
      release: async () => { releases++; },
    } };
  } } as Agents;
  return { agents, cursors, get observer() { return observer; },
    get releases() { return releases; }, get unsubscribes() { return unsubscribes; } };
}

test("the subscribed directory collects 201 agents and applies concurrent changes only to the complete snapshot", async () => {
  let finish!: (value: Page) => void;
  const last = new Promise<Page>(done => { finish = done; });
  const source = fixture(async cursor => cursor === "one" ? page(100, 100, "two") : last);
  const snapshots: Agent[][] = [];
  const changes: string[] = [];
  const stop = observeAgentDirectory(source.agents, new AbortController().signal,
    rows => snapshots.push(rows), change => changes.push(change.kind), () => assert.fail("unexpected error"), () => {});
  await flush();
  source.observer.snapshot?.(page(0, 100, "one"));
  await flush();
  assert.equal(snapshots.length, 0);
  source.observer.update?.({ type: "agent_update", payload: { kind: "remove", agentId: "0" } });
  source.observer.update?.({ type: "agent_update", payload: { kind: "upsert", agent: agent(200, "running") } });
  finish(page(200, 1, null));
  await flush();
  assert.deepEqual(source.cursors, ["one", "two"]);
  assert.equal(snapshots[0].length, 200);
  assert.equal(snapshots[0].some(value => value.id === "0"), false);
  assert.equal(snapshots[0].find(value => value.id === "200")?.status, "running");
  source.observer.update?.({ type: "agent_update", payload: { kind: "remove", agentId: "1" } });
  assert.deepEqual(changes, ["remove"]);
  stop();
  assert.equal(source.releases, 1);
  assert.equal(source.unsubscribes, 1);
});

test("a restored snapshot supersedes an earlier page and cleanup prevents any late publication", async () => {
  let finish!: (value: Page) => void;
  const delayed = new Promise<Page>(done => { finish = done; });
  const source = fixture(async () => delayed);
  const snapshots: Agent[][] = [];
  const stop = observeAgentDirectory(source.agents, new AbortController().signal,
    rows => snapshots.push(rows), () => {}, () => assert.fail("unexpected error"), () => {});
  await flush();
  source.observer.snapshot?.(page(0, 100, "one"));
  source.observer.snapshot?.(page(300, 1, null));
  assert.deepEqual(snapshots.map(rows => rows.map(value => value.id)), [["300"]]);
  stop();
  finish(page(100, 1, null));
  await flush();
  assert.equal(snapshots.length, 1);
});

test("duplicate agents, stalled cursors and failed later pages cannot publish a false empty or partial directory", async () => {
  for (const next of [
    async () => page(0, 1, null),
    async () => page(100, 1, "one"),
    async () => { throw Error("disconnected"); },
  ]) {
    const source = fixture(next);
    let errors = 0;
    const stop = observeAgentDirectory(source.agents, new AbortController().signal,
      () => assert.fail("must preserve the previous directory"), () => {}, () => { errors++; }, () => {});
    await flush();
    source.observer.snapshot?.(page(0, 100, "one"));
    await flush();
    assert.equal(errors, 1);
    stop();
  }
});
