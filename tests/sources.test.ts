import assert from "node:assert/strict";
import { appendFile, mkdtemp, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createCchpReader } from "../server/cchp.ts";
import { readCodex } from "../server/codex.ts";
import { createLifecycleCchpReader, projectLifecycleLocalSources } from "../server/lifecycle-cchp.ts";
import { projectCodex, projectGateway } from "../server/usage.ts";
import { readProgress, readTeamwork } from "../server/workflow.ts";

test("Lifecycle CCHP configuration coalesces reads and stops using a revoked token", async () => {
  const signal = new AbortController().signal;
  let now = 0;
  let token: string | null = "fixture-one";
  let reads = 0;
  const sent: string[] = [];
  const read = createLifecycleCchpReader(async () => {
    reads++;
    return token ? { baseUrl: "https://gateway.invalid", apiKeyId: "fixture-key", token } : null;
  }, async (_url, options) => {
    sent.push(new Headers(options?.headers).get("Authorization")!);
    return Response.json({ page: { items: [], nextCursor: null } });
  }, () => now);
  await Promise.all([read("a", signal), read("b", signal)]);
  assert.equal(reads, 1);
  token = "fixture-two";
  now += 15_000;
  await read("a", signal);
  token = null;
  now += 15_000;
  assert.equal(await read("a", signal), undefined);
  assert.deepEqual(sent, ["Bearer fixture-one", "Bearer fixture-one", "Bearer fixture-two"]);
});

test("gateway source generations change without revealing credentials and late old-source output is rejected", async () => {
  let now = 0;
  let token = "first-fixture";
  let finish!: () => void;
  const delayed = new Promise<void>(done => { finish = done; });
  let blocked = false;
  const reader = createLifecycleCchpReader(async () => ({
    baseUrl: "https://gateway.invalid", apiKeyId: "key", token,
  }), async (_url, options) => {
    if (new Headers(options?.headers).get("authorization") === "Bearer first-fixture" && blocked) await delayed;
    return Response.json({ page: { items: [], nextCursor: null } });
  }, () => now);
  const signal = new AbortController().signal;
  const first = await reader("thread", signal);
  blocked = true;
  const late = reader("other-thread", signal);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  token = "second-fixture";
  now += 15_000;
  const second = await reader("thread", signal);
  finish();
  assert.equal(await late, undefined);
  assert.ok(first?.cost?.sourceBinding);
  assert.ok(second?.cost?.sourceBinding);
  assert.notEqual(first.cost.sourceBinding, second.cost.sourceBinding);
  assert.equal(JSON.stringify([first, second]).includes("fixture"), false);
});

test("Lifecycle local sources require the configured daemon home and plug-in profile", () => {
  const values = {
    PENNIX_COMPONENT_PASEO_CLI: "y",
    PENNIX_PASEO_HOME: "$HOME/.paseo",
    PENNIX_PASEO_PLUGIN_PROFILE: "$HOME/pennix/profile.json",
    PENNIX_CODEX_HOME: "$HOME/.codex",
  };
  const home = join(homedir(), ".paseo");
  assert.deepEqual(projectLifecycleLocalSources({ values }, home), { codexHome: join(homedir(), ".codex") });
  assert.equal(projectLifecycleLocalSources({ values }, "/other"), undefined);
  assert.equal(projectLifecycleLocalSources({ values: { ...values, PENNIX_PASEO_PLUGIN_PROFILE: "" } }, home), undefined);
  assert.equal(projectLifecycleLocalSources({ values: { ...values, PENNIX_CODEX_HOME: "$HOME/../other" } }, home), undefined);
});

test("Codex counters use one exact cumulative sample and reject a wrong thread", () => {
  const record = {
    threadId: "a", usageAt: 80, compactionAt: 60,
    usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 37 },
    compactionWindow: 2,
  };
  const projection = projectCodex(record, "a", 100);
  assert.deepEqual(projection.cachedInput, { state: "ready", source: "codex", observedAt: 100, sampleAt: 80, value: 37 });
  assert.deepEqual(projection.cache, projection.cachedInput);
  assert.deepEqual(projection.compactions, { state: "ready", source: "codex", observedAt: 100, sampleAt: 60, value: 2 });
  assert.throws(() => projectCodex(record, "b", 100), /thread mismatch/);
  assert.throws(() => projectCodex({ ...record, usage: { ...record.usage, cached_input_tokens: 101 } }, "a", 100), /cache counters/);
  assert.equal(projectCodex({ threadId: "a", usage: {
    input_tokens: 0, output_tokens: 0, cached_input_tokens: 0,
  } }, "a", 100).cache?.state, "no-records");
});

test("gateway selects one request and sums cleared amounts exactly once", () => {
  const threadId = "a";
  const charge = { id: "one", threadId, settled: true, money: { currency: "USD", amount: "0.1" } };
  const ledger = {
    complete: true,
    requests: [
      { id: "first", threadId, completedAt: 1, streaming: true, ttftMs: 4, tps: 9, basis: "output-tokens" },
      { id: "second", threadId, completedAt: 2, streaming: true, ttftMs: 6 },
      { id: "other", threadId, completedAt: 3, streaming: false, ttftMs: 1 },
    ],
    charges: [charge, charge, { ...charge, id: "two", money: { currency: "USD", amount: "0.2" } },
      { id: "pending", threadId, settled: false }],
  };
  const projection = projectGateway(ledger, threadId, 100, "cchp");
  assert.deepEqual(projection.ttft, { source: "cchp", observedAt: 100, sampleAt: 2, requestId: "second", state: "ready", value: 6, basis: "已查请求中最近完成" });
  assert.equal(projection.tps?.sampleAt, projection.ttft?.sampleAt);
  assert.equal(projection.tps?.state, "no-records");
  assert.deepEqual(projection.cost, { source: "cchp", observedAt: 100, state: "partial", value: [{ currency: "USD", amount: "0.3" }] });
  assert.throws(() => projectGateway(ledger, "another", 100, "cchp"), /thread mismatch/);
  assert.throws(() => projectGateway({ ...ledger, charges: [charge, { ...charge, money: { currency: "USD", amount: "10" } }] }, threadId, 100, "cchp"), /Conflicting/);
});

test("gateway performance scope counts two stream candidates independently of four fee identities", () => {
  const first = { id: "first", threadId: "thread", completedAt: 1, streaming: true,
    ttftMs: 400, tps: 42, basis: "ttfb" };
  const second = { ...first, id: "second", completedAt: 2, ttftMs: 600, tps: 50 };
  const charges = ["first", "second", "nonstream", "historical"].map(id => ({
    id, threadId: "thread", settled: true, money: { currency: "CRED", amount: "1" },
  }));
  const reading = projectGateway({
    complete: false,
    requests: [first, second, first, { ...second, id: "nonstream", streaming: false }],
    charges: [...charges, charges[0]],
  }, "thread", 100, "cchp");
  assert.deepEqual(reading.ttft, { source: "cchp", observedAt: 100, sampleAt: 2, requestId: "second",
    state: "ready", value: 600, basis: "最近 2 条流式请求中最近完成" });
  assert.deepEqual(reading.tps, { ...reading.ttft, value: 50, basis: "最近 2 条流式请求中最近完成 · 按首字节计时" });
  assert.deepEqual(reading.cost, { source: "cchp", observedAt: 100, state: "partial",
    value: [{ currency: "CRED", amount: "4" }] });
});

test("Trellis reports only project counts and skips projects without a task directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-insights-"));
  try {
    let calls = 0;
    const run = async (args: string[], cwd: string) => {
      calls++;
      assert.equal(cwd, root);
      assert.deepEqual(args, ["task", "progress", "--json"]);
      return { planning: 0, in_progress: 2, completed: 3, cancelled: 9, partial: true };
    };
    assert.equal((await readProgress(root, run)).planning?.state, "unsupported");
    assert.equal(calls, 0);
    await mkdir(join(root, ".trellis", "tasks"), { recursive: true });
    const current = await readProgress(root, run, () => 20);
    assert.deepEqual(Object.keys(current), ["planning", "inProgress", "completed", "cancelled"]);
    assert.deepEqual(current.planning, { state: "waiting" });
    assert.deepEqual(current.cancelled, { state: "waiting" });
    const previous = { planning: 0, in_progress: 2, completed: 3 };
    assert.equal((await readProgress(root, async () => previous)).cancelled?.state, "unsupported");
    const zero = await readProgress(root, async () => ({ ...previous, cancelled: 0 }), () => 20);
    assert.deepEqual(zero.cancelled, { state: "ready", value: 0, source: "trellis", observedAt: 20 });
  } finally { await rm(root, { recursive: true }); }
});

test("Teamwork filters the owner, de-duplicates workers and preserves partial coverage", async () => {
  const now = 1_000_000;
  const calls: string[][] = [];
  const data = await readTeamwork("/fixture", "owner", async args => {
    calls.push(args);
    if (args[1] === "list") {
      assert.ok(args.includes("owner"));
      if (args[3] === "global") {
        assert.ok(!args.includes("--all-projects"));
        throw new Error("transient");
      }
      assert.ok(args.includes("--all-projects"));
      assert.ok(args.includes("--strict"));
      const same = { name: "root", project: "p", ownerSessionId: "owner",
        createdAt: "2026-12-30T01:00:00Z" };
      return [same, same, { ...same, project: "other-project" },
        { name: "other", project: "p", ownerSessionId: "other" }];
    }
    assert.equal(args[2], "root");
    assert.equal(args[args.indexOf("--owner-session") + 1], "owner");
    assert.equal(args[args.indexOf("--expected-created-at") + 1], "2026-12-30T01:00:00Z");
    assert.ok(args.includes("--project-key"));
    if (args.includes("other-project")) return [{ workerId: "a", lifecycle: "starting" }];
    const done = { workerId: "d", lifecycle: "done", updatedAt: new Date(now - 29_000).toISOString() };
    return { items: [
      { workerId: "a", lifecycle: "running", activity: "mid-turn" },
      { workerId: "b", lifecycle: "running", activity: "idle" },
      done, done, { ...done, workerId: "old", updatedAt: new Date(now - 30_000).toISOString() },
    ] };
  }, () => now);
  assert.deepEqual(data.ended, { state: "partial", value: 1, source: "teamwork", observedAt: now });
  assert.deepEqual(data.error, { state: "partial", value: 0, source: "teamwork", observedAt: now });
  assert.deepEqual(data.working, { state: "partial", value: 2, source: "teamwork", observedAt: now });
  assert.equal(calls.filter(args => args[1] === "workers").length, 2);
  assert.equal((await readTeamwork("/fixture", "owner", async () => [], () => now)).idle?.state, "ready");
});

test("legacy Teamwork telemetry never certifies failed discovery or a replaced channel as an empty scope", async () => {
  for (const failure of ["discovery", "workers", "creation"] as const) {
    const data = await readTeamwork("/fixture", "owner", async args => {
      if (args[1] === "list") {
        assert.ok(args.includes("--strict"));
        if (args[3] === "global") return [];
        if (failure === "discovery") throw new Error("incomplete discovery");
        return [{ name: "root", project: "p", ownerSessionId: "owner",
          ...(failure !== "creation" ? { createdAt: "2026-12-31T00:00:00Z" } : {}) }];
      }
      throw new Error("owner or creation record changed");
    });
    assert.equal(data.working?.state, "error", failure);
  }
  const empty = await readTeamwork("/fixture", "owner", async () => []);
  assert.equal(empty.working?.state, "ready");
  assert.equal(empty.working && "value" in empty.working && empty.working.value, 0);
});

test("Codex advances bounded history through long appends and rechecks a replaced log", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-history-"));
  try {
    await mkdir(join(home, "sessions"));
    const path = join(home, "sessions", "long.jsonl");
    const threadId = "long-thread";
    const signal = new AbortController().signal;
    const event = (type: string, payload: object) =>
      JSON.stringify({ timestamp: "2026-11-24T01:30:00Z", type, payload }) + "\n";
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      db.prepare("INSERT INTO threads VALUES (?, ?, 0)").run(threadId, path);
    } finally { db.close(); }
    const header = event("session_meta", { id: threadId });
    const usage = event("event_msg", { type: "token_count",
      info: { total_token_usage: { input_tokens: 200, output_tokens: 30, cached_input_tokens: 100 } } });
    const filler = event("response_item", { text: "x".repeat(40 * 1024) }).repeat(210);
    const read = () => readCodex(home, threadId, signal);
    const count = (projection: Awaited<ReturnType<typeof read>>) =>
      projection.compactions && ("value" in projection.compactions ? projection.compactions.value : projection.compactions.state);
    await writeFile(path, header + event("compacted", { window_number: 1 }) + filler + usage);
    const first = await read();
    assert.equal(first.input && "value" in first.input && first.input.value, 200);
    assert.equal(count(first), 1);
    const second = event("compacted", { window_number: 2, note: "合成" });
    await appendFile(path, second.slice(0, -3));
    assert.equal(count(await read()), 1);
    await appendFile(path, second.slice(-3));
    assert.equal(count(await read()), 2);
    await appendFile(path, event("event_msg", { type: "thread_rolled_back" }) + filler + usage);
    assert.equal(count(await read()), "error");
    assert.equal(count(await read()), "error");
    const replacement = join(home, "sessions", "replacement.jsonl");
    await writeFile(replacement, header + usage);
    await rename(replacement, path);
    assert.equal(count(await read()), 0);
  } finally { await rm(home, { recursive: true }); }
});

test("Codex rejects replaced open files and out-of-order checkpoint publications", async ({ mock }) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-replaced-"));
  try {
    await mkdir(join(home, "sessions"));
    const path = join(home, "sessions", "thread.jsonl");
    const replacement = join(home, "sessions", "new.jsonl");
    const record = (type: string, payload: object) =>
      JSON.stringify({ timestamp: "2026-12-30T01:00:00Z", type, payload }) + "\n";
    const header = record("session_meta", { id: "replaced-thread" });
    await writeFile(path, header + record("compacted", { window_number: 1 }));
    await writeFile(replacement, header);
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      db.prepare("INSERT INTO threads VALUES (?, ?, 0)").run("replaced-thread", path);
    } finally { db.close(); }
    const probe = await open(path);
    const prototype = Object.getPrototypeOf(probe);
    const original = prototype.stat;
    await probe.close();
    let calls = 0;
    mock.method(prototype, "stat", async function (this: typeof probe, ...args: unknown[]) {
      if (++calls === 2) await rename(replacement, path);
      return original.apply(this, args);
    });
    const result = await readCodex(home, "replaced-thread", new AbortController().signal);
    assert.equal(result.compactions?.state, "waiting");
    mock.restoreAll();
    const current = await readCodex(home, "replaced-thread", new AbortController().signal);
    assert.deepEqual(current.compactions && "value" in current.compactions && current.compactions.value, 0);
    await appendFile(path, record("compacted", { window_number: 1 }));
    let ready!: () => void;
    const atFinal = new Promise<void>(done => { ready = done; });
    let release!: () => void;
    const delayed = new Promise<void>(done => { release = done; });
    calls = 0;
    mock.method(prototype, "stat", async function (this: typeof probe, ...args: unknown[]) {
      const result = await original.apply(this, args);
      if (++calls === 2) { ready(); await delayed; }
      return result;
    });
    const oldRead = readCodex(home, "replaced-thread", new AbortController().signal);
    await atFinal;
    const newer = await readCodex(home, "replaced-thread", new AbortController().signal);
    release();
    assert.equal(newer.compactions && "value" in newer.compactions && newer.compactions.value, 1);
    assert.equal((await oldRead).compactions?.state, "waiting");
  } finally {
    mock.restoreAll();
    await rm(home, { recursive: true });
  }
});

test("Codex rechecks rewritten prefixes and a changed thread index before publishing", async ({ mock }) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-version-"));
  try {
    await mkdir(join(home, "sessions"));
    const path = join(home, "sessions", "thread.jsonl");
    const other = join(home, "sessions", "other.jsonl");
    const event = (type: string, payload: object) =>
      JSON.stringify({ timestamp: "2026-12-30T01:00:00Z", type, payload }) + "\n";
    const header = event("session_meta", { id: "version-thread" });
    const contents = (value: number, window: number) => header +
      event("compacted", { window_number: window }) +
      event("event_msg", { type: "token_count", info: {
        total_token_usage: { input_tokens: value, output_tokens: 30, cached_input_tokens: 20 },
      } }) + event("response_item", { text: "x".repeat(1024) });
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      db.prepare("INSERT INTO threads VALUES (?, ?, 0)").run("version-thread", path);
      await writeFile(path, contents(100, 1));
      await writeFile(other, contents(300, 3));
      const read = () => readCodex(home, "version-thread", new AbortController().signal);
      const value = (metric: Awaited<ReturnType<typeof read>>["input"]) =>
        metric && "value" in metric ? metric.value : metric?.state;
      assert.equal(value((await read()).input), 100);
      // Same inode, header and old boundary; only an earlier record and appended suffix differ.
      await writeFile(path, contents(200, 2) + event("response_item", { text: "append" }));
      const rewritten = await read();
      assert.equal(value(rewritten.input), 200);
      assert.equal(value(rewritten.compactions), 2);
      const probe = await open(path);
      const prototype = Object.getPrototypeOf(probe);
      const original = prototype.stat;
      await probe.close();
      let calls = 0;
      mock.method(prototype, "stat", async function (this: typeof probe, ...args: unknown[]) {
        if (++calls === 2) db.prepare("UPDATE threads SET rollout_path = ?").run(other);
        return original.apply(this, args);
      });
      assert.equal((await read()).input?.state, "waiting");
      mock.restoreAll();
      assert.equal(value((await read()).input), 300);
      calls = 0;
      mock.method(prototype, "stat", async function (this: typeof probe, ...args: unknown[]) {
        if (++calls === 2) db.exec("UPDATE threads SET archived = 1");
        return original.apply(this, args);
      });
      assert.equal((await read()).input?.state, "waiting");
      mock.restoreAll();
      assert.equal((await read()).input?.state, "unlinked");
    } finally { db.close(); }
  } finally {
    mock.restoreAll();
    await rm(home, { recursive: true });
  }
});

test("Codex reads structured metadata independent of field order and never certifies malformed events as zero", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-structure-"));
  try {
    await mkdir(join(home, "sessions"));
    const path = join(home, "sessions", "thread.jsonl");
    const time = "2026-12-30T01:00:00Z";
    const header = JSON.stringify({ timestamp: time, type: "session_meta", payload: { id: "structure-thread" } }) + "\n";
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      db.prepare("INSERT INTO threads VALUES (?, ?, 0)").run("structure-thread", path);
    } finally { db.close(); }
    const read = () => readCodex(home, "structure-thread", new AbortController().signal);
    const usage = JSON.stringify({ payload: { info: { total_token_usage: {
      input_tokens: 200, output_tokens: 30, cached_input_tokens: 20,
    } }, type: "token_count" }, type: "event_msg", timestamp: time }, null, 0)
      .replaceAll(":", ": ") + "\n";
    await writeFile(path, header + usage);
    const structured = await read();
    assert.equal(structured.input && "value" in structured.input && structured.input.value, 200);
    await appendFile(path, `{"timestamp":"${time}","type":"event_msg","payload":{"type": "thread_rolled_back"}}\n`);
    assert.equal((await read()).compactions?.state, "error");
    await writeFile(path, header + `{"timestamp":"${time}","type":"compacted","payload":{"window_number":1,\n`);
    assert.equal((await read()).compactions?.state, "error");
    await writeFile(path, header + JSON.stringify({
      timestamp: time, type: "event_msg", payload: { type: "other", nested: { type: "thread_rolled_back" } },
    }) + "\n");
    const unrelated = await read();
    assert.equal(unrelated.compactions && "value" in unrelated.compactions && unrelated.compactions.value, 0);
    await appendFile(path, JSON.stringify({ timestamp: time, type: "compacted", payload: {
      replacement_history: [{ text: "x".repeat(350 * 1024), window_number: 99 }], window_number: 1,
    } }) + "\n");
    await appendFile(path, JSON.stringify({ timestamp: time, type: "event_msg", payload: {
      type: "agent_message", message: "x".repeat(80 * 1024),
    } }) + "\n");
    const large = await read();
    assert.equal(large.compactions && "value" in large.compactions && large.compactions.value, 1,
      "normal large compactions and unrelated messages must not corrupt the counter");
    await appendFile(path, JSON.stringify({ timestamp: time, type: "event_msg", payload: {
      padding: "x".repeat(33 * 1024), type: "thread_rolled_back",
    } }) + "\n");
    assert.equal((await read()).compactions?.state, "error");
  } finally { await rm(home, { recursive: true }); }
});

test("Codex continues a timed-out scan and completes a growing log beyond the former byte cap", async ({ mock }) => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-budget-"));
  try {
    await mkdir(join(home, "sessions"));
    const path = join(home, "sessions", "thread.jsonl");
    const event = (type: string, payload: object) =>
      JSON.stringify({ timestamp: "2026-12-30T01:00:00Z", type, payload }) + "\n";
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      db.prepare("INSERT INTO threads VALUES (?, ?, 0)").run("budget-thread", path);
    } finally { db.close(); }
    await writeFile(path, event("session_meta", { id: "budget-thread" }) + event("event_msg", {
      type: "token_count", info: { total_token_usage: { input_tokens: 222, output_tokens: 33, cached_input_tokens: 111 } },
    }));
    const filler = event("response_item", { text: "x".repeat(40 * 1024) }).repeat(26);
    for (let i = 0; i < 65; i++) await appendFile(path, filler);
    const signal = new AbortController().signal;
    let ticks = 0;
    mock.method(performance, "now", () => ticks++ < 2 ? 0 : 2001);
    const first = await readCodex(home, "budget-thread", signal);
    mock.restoreAll();
    assert.equal(first.input?.state, "waiting");
    assert.equal(first.compactions?.state, "waiting");
    const completed = await readCodex(home, "budget-thread", signal);
    assert.equal(completed.input && "value" in completed.input && completed.input.value, 222);
    assert.equal(completed.compactions && "value" in completed.compactions && completed.compactions.value, 0);
    await appendFile(path, event("compacted", { window_number: 1 }));
    const growing = await readCodex(home, "budget-thread", signal);
    assert.equal(growing.compactions && "value" in growing.compactions && growing.compactions.value, 1,
      "a changed long file must be able to complete a fresh scan");
    await appendFile(path, '{"timestamp":"2026-12-30T01:00:00Z","type":"event_msg","payload":{"type":"token_count",invalid}\n');
    assert.equal((await readCodex(home, "budget-thread", signal)).input?.state, "error");
  } finally { mock.restoreAll(); await rm(home, { recursive: true }); }
});

test("Codex adapter follows only the indexed thread and projects known metadata", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-codex-fixture-"));
  const signal = new AbortController().signal;
  try {
    await mkdir(join(home, "sessions"));
    const indexed = join(home, "sessions", "rollout-fixture.jsonl");
    const misplaced = join(home, "private.jsonl");
    const db = new DatabaseSync(join(home, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT, archived INT)");
      const insert = db.prepare("INSERT INTO threads VALUES (?, ?, 0)");
      insert.run("thread-a", indexed);
      insert.run("thread-b", indexed);
      insert.run("outside", misplaced);
    } finally { db.close(); }
    const event = (type: string, payload: object) => JSON.stringify({ timestamp: "2026-11-24T01:30:00Z", type, payload });
    const contents = [
      event("session_meta", { id: "thread-a", base_instructions: "test-only system text" }),
      event("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 100, output_tokens: 30, cached_input_tokens: 40 } } }),
      event("response_item", { type: "message", content: [{ type: "compacted", payload: { window_number: 90 } }] }),
      event("compacted", { history: [{ window_number: 99, text: "test-only nested content" }], window_number: 2 }),
    ];
    await writeFile(indexed, `${contents.join("\n")}\n`);
    await writeFile(misplaced, `${contents[0]}\n`);
    const reading = await readCodex(home, "thread-a", signal);
    assert.deepEqual(Object.values(reading).map(value => "value" in value ? value.value : value.state), [100, 30, 40, 40, 2]);
    assert.doesNotMatch(JSON.stringify(reading), /test-only/);
    assert.equal((await readCodex(home, "thread-b", signal)).input?.state, "unlinked");
    assert.equal((await readCodex(home, "outside", signal)).input?.state, "forbidden");
    await writeFile(indexed, `${contents.join("\n")}\n${event("event_msg", { type: "thread_rolled_back" })}\n`);
    assert.equal((await readCodex(home, "thread-a", signal)).compactions?.state, "error");
    const longResponse = event("response_item", { type: "message", text: " ".repeat(9 * 1024 * 1024) });
    const oldCompaction = `${contents.join("\n")}\n${longResponse}\n`;
    await writeFile(indexed, oldCompaction);
    const recovered = await readCodex(home, "thread-a", signal);
    assert.equal(recovered.compactions?.state, "ready");
    assert.equal(recovered.compactions && "value" in recovered.compactions && recovered.compactions.value, 2);
    assert.equal(recovered.cachedInput?.state, "ready");
    assert.equal(recovered.compactions?.sampleAt, Date.parse("2026-11-24T01:30:00Z"));
    await writeFile(indexed, `${oldCompaction}${event("event_msg", { type: "thread_rolled_back" })}\n`);
    assert.equal((await readCodex(home, "thread-a", signal)).compactions?.state, "error");
    const scopedContents = [
      event("session_meta", { account_scoped: true, creator_user_id: "fixture", creator_account_id: "fixture",
        session_id: "thread-a", id: "thread-a", base_instructions: "test-only system text" }),
      ...contents.slice(1),
    ].map((line, ordinal) => line.replace(',"type":', `,"ordinal":${ordinal},"type":`));
    await writeFile(indexed, `${scopedContents.join("\n")}\n`);
    assert.deepEqual(Object.values(await readCodex(home, "thread-a", signal)).map(value =>
      "value" in value ? value.value : value.state), [100, 30, 40, 40, 2]);
    await writeFile(indexed, `${scopedContents.join("\n").replace('"id":"thread-a"', '"id":"thread-b"')}\n`);
    assert.equal((await readCodex(home, "thread-a", signal)).input?.state, "unlinked");
  } finally { await rm(home, { recursive: true }); }
});

test("CCHP adapter queries exact thread and key and rejects other rows", async () => {
  const signal = new AbortController().signal;
  const opts = { baseUrl: "https://gateway.invalid/", token: "fixture-key", apiKeyId: "key1" };
  const old = {
    requestId: "old", sessionId: "thread", apiKeyId: "key1", completedAt: "2026-11-24T02:00:00Z",
    streaming: true, status: "succeeded", ttftMs: 400, tpsMilli: 42000, tpsBasis: "ttft", costUnits: 5000000001, adjustedCostUnits: null,
  };
  let calls = 0;
  const read = createCchpReader(opts, async (input, init) => {
    calls++;
    const url = new URL(String(input));
    assert.equal(url.pathname, "/api/account/usage/logs");
    assert.equal(url.searchParams.get("sessionId"), "thread");
    assert.equal(url.searchParams.get("apiKeyIds"), "key1");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    const latest = { ...old, requestId: "latest", completedAt: "2026-11-24T02:01:00Z",
      ttftMs: 1234, tpsMilli: null, adjustedCostUnits: 3 };
    const nonstream = { ...old, requestId: "nonstream", streaming: false, costUnits: 10 };
    const pending = { ...old, requestId: "pending", completedAt: null };
    return Response.json({ page: url.searchParams.has("cursor") ?
      { items: [latest, old, nonstream, pending], nextCursor: null } : { items: [old], nextCursor: "next" } });
  });
  const reading = await read("thread", signal);
  assert.equal(calls, 2);
  assert.equal("value" in reading.ttft! && reading.ttft.value, 400);
  assert.equal(reading.tps?.state, "stale");
  assert.equal(reading.ttft?.requestId, reading.tps?.requestId);
  assert.equal(reading.cost?.state, "partial");
  assert.deepEqual("value" in reading.cost! && reading.cost.value, [{ currency: "CRED", amount: "0.5000000014" }]);
  const wrong = createCchpReader(opts, async () => Response.json({
    page: { items: [{ ...old, sessionId: "different" }], nextCursor: null },
  }));
  assert.equal((await wrong("thread", signal)).ttft?.state, "unlinked");
});

test("gateway throttling and denied access clear rather than reuse an old reading", async () => {
  const signal = new AbortController().signal;
  const opts = { baseUrl: "https://gateway.invalid/", token: "fixture-key", apiKeyId: "key1" };
  let calls = 0;
  let time = 10_000;
  const read = createCchpReader(opts, async () => {
    calls++;
    return calls === 1
      ? new Response(null, { status: 429, headers: { "Retry-After": "2" } })
      : new Response(null, { status: 403 });
  }, () => time);
  assert.equal((await read("thread", signal)).ttft?.state, "rate-limited");
  assert.equal((await read("thread", signal)).tps?.state, "rate-limited");
  assert.equal(calls, 1);
  time += 2000;
  assert.equal((await read("thread", signal)).ttft?.state, "forbidden");
  assert.equal(calls, 2);
});

test("CCHP totals the session beyond three pages and refreshes performance between cost scans", async () => {
  const signal = new AbortController().signal;
  const opts = { baseUrl: "https://gateway.invalid", token: "fixture-key", apiKeyId: "key1" };
  let clock = 60_000;
  let pages = 0;
  const read = createCchpReader(opts, async input => {
    const url = new URL(String(input));
    const page = Number(url.searchParams.get("cursor") ?? 0);
    pages++;
    return Response.json({ page: {
      nextCursor: page < 4 ? String(page + 1) : null,
      items: [{
        requestId: `request-${page}`, sessionId: "thread", apiKeyId: "key1",
        completedAt: new Date(clock - page).toISOString(), streaming: true, status: "succeeded",
        ttftMs: clock, tpsMilli: 42000, tpsBasis: "ttfb",
        costUnits: 10_000_000_000, adjustedCostUnits: null,
      }],
    } });
  }, () => clock);
  const first = await read("thread", signal);
  assert.equal(pages, 5);
  assert.deepEqual(first.cost, {
    source: "cchp", observedAt: 60_000, state: "ready",
    basis: "按请求查询上界筛选，金额为扫描时已结算值",
    value: [{ currency: "CRED", amount: "5" }],
  });
  clock += 15_000;
  const second = await read("thread", signal);
  assert.equal(pages, 10);
  assert.deepEqual(second.cost, first.cost);
  assert.equal("value" in second.ttft! && second.ttft.value, clock);
  assert.equal(second.ttft?.state, "ready");
  assert.equal(second.tps && "basis" in second.tps && second.tps.basis, "已查请求中最近完成 · 按首字节计时");
  clock += 45_000;
  const next = await read("thread", signal);
  assert.equal(next.cost && "observedAt" in next.cost && next.cost.observedAt, clock);
  assert.equal(pages, 15);
});

test("CCHP resumes billing past 2,000 requests and checks the newest stream separately", async () => {
  const signal = new AbortController().signal;
  const opts = { baseUrl: "https://gateway.invalid", token: "fixture-key", apiKeyId: "key1" };
  let clock = 60_000;
  const deepPages: number[] = [];
  let rateLimited = false;
  const read = createCchpReader(opts, async input => {
    const url = new URL(String(input));
    const offset = Number(url.searchParams.get("cursor") ?? 0);
    const cutoff = url.searchParams.get("end");
    if (cutoff) {
      assert.equal(cutoff, new Date(60_000).toISOString());
      deepPages.push(offset);
      if (offset === 2000 && !rateLimited) {
        rateLimited = true;
        return new Response(null, { status: 429, headers: { "Retry-After": "1" } });
      }
    }
    const limit = Number(url.searchParams.get("limit"));
    const end = Math.min(offset + limit, 2031);
    return Response.json({ page: {
      nextCursor: end < 2031 ? String(end) : null,
      items: Array.from({ length: end - offset }, (_, index) => {
        // The final page overlaps the previous one by one record.
        const ordinal = Math.max(0, offset + index - (offset >= 2000 ? 1 : 0));
        return {
          requestId: `req-${ordinal}`, sessionId: "thread", apiKeyId: "key1",
          completedAt: new Date(60_000 - ordinal).toISOString(), streaming: true, status: "succeeded",
          ttftMs: 1234, tpsMilli: 42_000, tpsBasis: "ttfb",
          costUnits: 10_000_000_000, adjustedCostUnits: null,
        };
      }),
    } });
  }, () => clock);
  const partial = (await read("thread", signal)).cost;
  assert.equal(partial?.state, "partial");
  assert.equal(partial.hasMoreBilling, true);
  assert.deepEqual("value" in partial && partial.value, [{ currency: "CRED", amount: "2000" }]);
  clock += 15_000;
  const throttled = (await read("thread", signal)).cost;
  assert.equal(throttled?.state, "rate-limited");
  assert.equal(throttled?.hasMoreBilling, true);
  assert.equal(throttled?.retryAt, clock + 1000);
  assert.equal((await read("thread", signal)).cost?.state, "rate-limited");
  clock += 600_000;
  const final = await read("thread", signal);
  assert.deepEqual(deepPages, [...Array.from({ length: 10 }, (_, i) => i * 200), 2000, 2000]);
  assert.deepEqual(final.cost, { source: "cchp", observedAt: clock, sampleAt: 60_000, state: "stale",
    basis: "按请求查询上界筛选，本轮金额扫描较早",
    value: [{ currency: "CRED", amount: "2030" }] });
  assert.equal(final.ttft && "value" in final.ttft && final.ttft.value, 1234);
  assert.equal(final.ttft?.state, "stale");
  assert.equal(final.ttft?.requestId, "req-0");
});

test("CCHP ends pagination on the final page while the amount stays partial", async () => {
  const reader = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture-key", apiKeyId: "key1" },
    async () => Response.json({ page: { nextCursor: null, totalIsLowerBound: true, items: [
      { requestId: "settled", sessionId: "thread", apiKeyId: "key1", completedAt: new Date(1).toISOString(),
        streaming: false, status: "succeeded", adjustedCostUnits: 25_000_000_000 },
      { requestId: "pending", sessionId: "thread", apiKeyId: "key1", completedAt: null, streaming: true, status: "in_progress" },
    ] } }), () => 2);
  const { cost } = await reader("thread", new AbortController().signal);
  assert.deepEqual(cost, { source: "cchp", observedAt: 2, state: "partial",
    basis: "按请求查询上界筛选，金额为扫描时已结算值",
    value: [{ currency: "CRED", amount: "2.5" }] });
});

test("a lower-bound first page cannot be promoted to full coverage by an unmarked final page", async () => {
  const reader = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture-key", apiKeyId: "key" },
    async input => {
      const first = !new URL(String(input)).searchParams.has("cursor");
      return Response.json({ page: { nextCursor: first ? "next" : null,
        totalIsLowerBound: first ? true : undefined, items: [{
          requestId: first ? "a" : "b", sessionId: "thread", apiKeyId: "key",
          completedAt: new Date(1000).toISOString(), streaming: true, status: "succeeded",
          ttftMs: 4, tpsMilli: 5000, tpsBasis: "ttfb", adjustedCostUnits: 10000000000,
        }] } });
    }, () => 2000);
  const result = await reader("thread", new AbortController().signal);
  assert.equal(result.cost?.state, "partial");
  assert.equal(result.ttft?.state, "waiting");
  assert.equal(result.tps?.state, "waiting");
});

test("performance age follows successful stream candidates, including same-time incomplete measurements", async () => {
  const complete = { requestId: "a", sessionId: "thread", apiKeyId: "key",
    completedAt: new Date(1000).toISOString(), streaming: true, status: "succeeded",
    ttftMs: 4, tpsMilli: 5000, tpsBasis: "ttfb", adjustedCostUnits: 1 };
  for (const [extra, state] of [
    [{ requestId: "z", streaming: false, completedAt: new Date(1500).toISOString() }, "ready"],
    [{ requestId: "z", status: "failed", completedAt: new Date(1500).toISOString() }, "ready"],
    [{ requestId: "b", tpsMilli: null }, "stale"],
  ] as const) {
    const reader = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture-key", apiKeyId: "key" },
      async () => Response.json({ page: { nextCursor: null, items: [complete, { ...complete, ...extra }] } }), () => 2000);
    const result = await reader("thread", new AbortController().signal);
    assert.equal(result.ttft?.state, state);
    assert.equal(result.ttft?.requestId, "a");
    assert.match(result.tps?.basis ?? "", /按首字节计时/);
  }
});

test("CCHP retains a verified pair without promoting an incomplete scan when historical pages fail", async () => {
  const opts = { baseUrl: "https://gateway.invalid", token: "fixture", apiKeyId: "key1" };
  for (const failure of ["server", "transport", "throttle", "invalid", "cancel"] as const) {
    const lifetime = new AbortController();
    let now = 60_000;
    let fail = false;
    let deep = false;
    const row = (id: string, cutoff: number) => ({
      requestId: id, sessionId: "thread", apiKeyId: "key1", completedAt: new Date(cutoff).toISOString(),
      streaming: true, status: "succeeded", ttftMs: cutoff, tpsMilli: 42_000, tpsBasis: "ttfb", adjustedCostUnits: 10_000_000_000,
    });
    const reader = createCchpReader(opts, async input => {
      const url = new URL(String(input));
      const cutoff = Date.parse(url.searchParams.get("end")!);
      const page = Number(url.searchParams.get("cursor") ?? 0);
      if (page === 10 && fail) {
        if (failure === "cancel") {
          lifetime.abort();
          return new Response(null, { status: 503 });
        }
        if (failure === "server") return new Response(null, { status: 503 });
        if (failure === "transport") throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" }),
        });
        if (failure === "throttle") return new Response(null, { status: 429, headers: { "Retry-After": "1" } });
        return Response.json({ page: { items: "invalid", nextCursor: null } });
      }
      return Response.json({ page: { items: [row(`history-${page}`, cutoff)],
        nextCursor: deep && page < 10 ? String(page + 1) : null } });
    }, () => now);
    const signal = lifetime.signal;
    const verified = await reader("thread", signal);
    assert.equal(verified.ttft?.state, "ready");
    deep = true;
    now += 60_001;
    assert.equal((await reader("thread", signal)).cost?.hasMoreBilling, true);
    fail = true;
    now += 15_000;
    const reading = await reader("thread", signal);
    if (failure === "cancel") {
      for (const metric of Object.values(reading)) assert.deepEqual(metric, { source: "cchp", state: "error" });
      continue;
    }
    assert.deepEqual(reading.ttft, { ...verified.ttft, state: "stale" }, failure);
    assert.deepEqual(reading.tps, { ...verified.tps, state: "stale" }, failure);
    assert.equal(reading.cost?.state, failure === "throttle" ? "rate-limited" :
      failure === "invalid" ? "error" : "stale", failure);
    if (failure === "throttle") assert.equal(reading.cost?.retryAt, now + 1000);
    fail = false;
    now += 15_000;
    let recovered = await reader("thread", signal);
    if (failure === "invalid") {
      assert.equal(recovered.cost?.state, "partial");
      assert.equal(recovered.cost?.hasMoreBilling, true);
      recovered = await reader("thread", signal);
    }
    assert(["ready", "stale"].includes(recovered.ttft?.state ?? ""), failure);
    assert.equal(recovered.ttft?.requestId, recovered.tps?.requestId);
    assert.equal(recovered.cost?.state, "ready", failure);
    assert.deepEqual(recovered.cost && "value" in recovered.cost && recovered.cost.value,
      [{ currency: "CRED", amount: "11" }], failure);
  }
});

test("CCHP selects the latest successful completion beyond the warm-page prefix", async () => {
  const read = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture", apiKeyId: "key1" },
    async input => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("cursor") ?? 0);
      const row = (id: string, completed: number, status = "succeeded", tps: number | null = 40500) => ({
        requestId: id, sessionId: "thread", apiKeyId: "key1", streaming: true, status,
        completedAt: new Date(completed).toISOString(), ttftMs: completed, tpsMilli: tps, tpsBasis: "ttft",
        adjustedCostUnits: 0,
      });
      return Response.json({ page: { nextCursor: page < 4 ? String(page + 1) : null, items: page === 4
        ? [row("long-a", 9000), row("long-b", 9000)]
        : [row(`short-${page}`, 3000), ...(page ? [] : [row("failed", 9999, "failed"),
          row("not-measured", 9998, "succeeded", null)])] } });
    }, () => 10000);
  const { ttft, tps } = await read("thread", new AbortController().signal);
  assert.equal(ttft?.requestId, "long-b");
  assert.equal(tps?.requestId, "long-b");
  assert.equal(ttft && "value" in ttft && ttft.value, 9000);
  assert.equal(tps && "value" in tps && tps.value, 40.5);
  assert.equal(ttft?.state, "stale");
});

test("CCHP performance continues past the billing row limit without publishing an unproven prefix", async () => {
  let pages = 0;
  const read = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture", apiKeyId: "key1" },
    async input => {
      const url = new URL(String(input));
      const offset = Number(url.searchParams.get("cursor") ?? 0);
      const end = Math.min(offset + 200, 20_501);
      pages++;
      return Response.json({ page: { nextCursor: end < 20_501 ? String(end) : null,
        items: Array.from({ length: end - offset }, (_, i) => {
          const n = offset + i;
          return { requestId: `row-${n}`, sessionId: "thread", apiKeyId: "key1", streaming: true,
            status: "succeeded", completedAt: new Date(n === 20_500 ? 9999 : 1).toISOString(),
            ttftMs: n === 20_500 ? 900 : 1, tpsMilli: 42500, tpsBasis: "ttfb", adjustedCostUnits: 1 };
        }) } });
    }, () => 10000);
  const signal = new AbortController().signal;
  for (let i = 0; i < 10; i++) assert.equal((await read("thread", signal)).ttft?.state, "waiting");
  const result = await read("thread", signal);
  assert.equal(result.ttft?.requestId, "row-20500");
  assert.equal(result.tps?.requestId, "row-20500");
  assert.equal(result.ttft?.state, "ready");
  assert.equal(result.cost?.state, "partial");
  assert.equal(result.cost?.hasMoreBilling, undefined);
  assert.equal(pages, 103);
});

test("CCHP resumes validated pages after server and transport failures but discards them on denial", async () => {
  const pages: string[] = [];
  let attempt = 0;
  const signal = new AbortController().signal;
  const reader = createCchpReader({ baseUrl: "https://gateway.invalid", token: "fixture", apiKeyId: "key1" },
    async input => {
      const url = new URL(String(input));
      const cursor = url.searchParams.get("cursor");
      if (!url.searchParams.has("end")) return Response.json({ page: { nextCursor: null, items: [] } });
      pages.push(cursor ?? "start");
      if (cursor) {
        attempt++;
        if (attempt === 1) return new Response(null, { status: 503 });
        if (attempt === 2) throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" }),
        });
        if (attempt === 3) return new Response(null, { status: 403 });
      }
      return Response.json({ page: { nextCursor: cursor ? null : "next", items: [{
        requestId: cursor ?? "start", sessionId: "thread", apiKeyId: "key1", completedAt: new Date(1).toISOString(),
        adjustedCostUnits: 10_000_000_000, streaming: true, status: "succeeded", ttftMs: 2300, tpsMilli: 40500, tpsBasis: "ttft",
      }] } });
    }, () => 2);
  for (let i = 0; i < 2; i++) {
    const { cost, ttft, tps } = await reader("thread", signal);
    assert.equal(cost?.state, "partial");
    assert.equal(cost.hasMoreBilling, true);
    assert.deepEqual("value" in cost && cost.value, [{ currency: "CRED", amount: "1" }]);
    assert.equal("value" in ttft!, false);
    assert.equal("value" in tps!, false);
  }
  const denied = (await reader("thread", signal)).cost;
  assert.deepEqual(denied, { state: "forbidden", source: "cchp" });
  assert.deepEqual(pages, ["start", "next", "next", "next"]);
  const complete = (await reader("thread", signal)).cost;
  assert.deepEqual(complete, { source: "cchp", state: "ready", observedAt: 2,
    basis: "按请求查询上界筛选，金额为扫描时已结算值",
    value: [{ amount: "2", currency: "CRED" }] });
  assert.deepEqual(pages.slice(-2), ["start", "next"]);
});
