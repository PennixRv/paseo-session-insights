import assert from "node:assert/strict";
import test from "node:test";
import { createCopilotView } from "../client/copilot-state.ts";
import type { CopilotReading } from "../shared/copilot.ts";

const resetAt = 600_000;
const ready = {
  state: "enabled",
  quota: { used: 1, limit: 10, percent: 10, unlimited: false, resetAt },
  usage: { input: 30, output: 8, requests: 1, cache: 20 },
} satisfies CopilotReading;

test("the sidebar and a reopened summary share one in-flight refresh and reuse the same snapshot", async () => {
  let requests = 0;
  let time = 1;
  let resolve!: (reading: CopilotReading) => void;
  const result = new Promise<CopilotReading>(done => { resolve = done; });
  const view = createCopilotView(() => { requests++; return result; }, () => time);
  const sidebar = view.refresh();
  const summary = view.refresh();
  assert.equal(sidebar, summary);
  resolve(ready);
  await Promise.all([sidebar, summary]);
  const stop = view.subscribe(() => {});
  stop();
  time += 59_999;
  await view.refresh();
  assert.equal(requests, 1);
  assert.equal(view.snapshot(), ready);
});

test("refresh and reset retain a marked display until the source supplies a replacement", async () => {
  let time = 1;
  let reject!: (error: Error) => void;
  const second = new Promise<CopilotReading>((_done, fail) => { reject = fail; });
  const view = createCopilotView(() => time === 1 ? Promise.resolve(ready) : second, () => time);
  await view.refresh();
  time += 60_000;
  const refresh = view.refresh();
  assert.equal(view.snapshot(), ready);
  reject(new Error("disconnected"));
  await refresh;
  assert.deepEqual(view.snapshot(), { ...ready, quotaStale: true, usageStale: true });
  time = resetAt;
  assert.deepEqual(view.snapshot(), { ...ready, quotaStale: true, usageStale: true });
  assert.equal(view.snapshot(), view.snapshot());
  assert.equal(view.expiryDelay(), Infinity);
  const otherHost = createCopilotView(async () => ({ state: "disabled" }));
  await otherHost.refresh();
  assert.deepEqual(otherHost.snapshot(), { state: "disabled" });
});
