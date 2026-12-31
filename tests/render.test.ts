import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import ts from "typescript";
import { act, create, type ReactTestRenderer } from "react-test-renderer";

const fixture = new URL("./fixtures/render-host.tsx", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "react-native" || specifier === "@getpaseo/plugin/client/ui" ||
      (specifier === "@getpaseo/plugin/client" && context.parentURL !== fixture))
      return { url: fixture, shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    return { format: "module", shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText };
  },
});
after(() => hooks.deregister());
const { createHarness } = await import("./fixtures/render-harness.tsx");

function text(node: any): string {
  return typeof node === "string" ? node : node?.children?.map(text).join("") ?? "";
}
function find(node: any, id: string): any {
  if (Array.isArray(node)) return node.map(child => find(child, id)).find(Boolean);
  if (!node || typeof node === "string") return undefined;
  return node.props?.testID === id ? node : find(node.children, id);
}

test("actual Footer and LivePill preserve A→B→A commits through real SDK providers", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  (globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) };
  (globalThis as any).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
  const harness = createHarness();
  let root: ReactTestRenderer | undefined;
  let mountKey = 0;
  const commits: any[] = [];
  const frame = () => {
    const json = root?.toJSON();
    return { title: text(find(json, "insights-sidebar-title")), task: text(find(json, "insights-current-task")),
      pill: text(find(json, "insights-static-pill")), copy: !!find(json, "insights-copy-session-id"),
      all: JSON.stringify(json) };
  };
  const tree = () => harness.tree(() => { if (root) commits.push(frame()); }, mountKey);
  async function update(action: () => void) {
    commits.length = 0;
    await act(async () => { action(); root!.update(tree()); });
    assert.ok(commits.length > 0);
    return [...commits];
  }
  try {
    await act(async () => { root = create(tree()); });
    assert.equal(frame().title, "工作区 A");
    assert.equal(frame().task, "task-a");
    assert.ok(frame().pill);
    await act(async () => {
      root!.root.find(node => typeof node.type === "string" && node.props.testID === "insights-copy-session-id").props.onPress();
    });
    assert.deepEqual(harness.copied, ["thread-a"]);
    await update(() => harness.focus("b"));
    assert.equal(frame().task, "task-b");
    const back = await update(() => harness.focus("a"));
    assert.ok(back.every(value => value.title === "工作区 A" && value.task === "task-a" && value.pill));
    const gap = await update(() => harness.gap(true));
    assert.ok(gap.every(value => value.title === "工作区 A" && value.task === "task-a" && value.pill && !value.copy));
    await update(() => harness.gap(false));
    const renamed = await update(() => harness.rename("a", "工作区 A 改名"));
    assert.equal(renamed[0].title, "工作区 A 改名");
    assert.ok(renamed.every(value => !value.all.includes("上次任务")));
    await update(() => harness.focus(undefined));
    assert.equal(frame().title, "工作区 A 改名");
    await update(() => harness.focus("a"));
    const before = harness.calls.filter((call: string) => call.startsWith("insights.snapshot.v2")).length;
    await update(() => harness.focus("b"));
    await update(() => harness.focus("a"));
    assert.equal(harness.calls.filter((call: string) => call.startsWith("insights.snapshot.v2")).length, before);
    const remounted = await update(() => { mountKey++; });
    assert.ok(remounted.every(value => value.title === "工作区 A 改名" && value.task === "task-a" && value.pill));
    const cold = await update(() => harness.focus("c"));
    assert.equal(cold[0].title, "工作区 C");
    assert.equal(cold[0].task, "task-a");
    assert.equal(frame().task, "task-c");
    const fromCold = await update(() => harness.focus("a"));
    assert.ok(fromCold.every(value => value.title === "工作区 A 改名" && value.task === "task-a"));
    await update(() => harness.online(false));
    harness.endTask("a");
    await update(() => harness.online(true));
    assert.equal(frame().task.trim(), "");
    assert.ok(!frame().all.includes("task-a"));
    await update(() => harness.online(false));
    harness.deny("a");
    await update(() => harness.online(true));
    assert.equal(frame().title.trim(), "");
    assert.equal(frame().copy, false);
    await update(() => harness.remove("a"));
    assert.equal(frame().title.trim(), "");
    assert.equal(frame().pill, "");
  } finally {
    await act(async () => { root?.unmount(); harness.dispose(); });
    (globalThis as any).window = originalWindow;
    (globalThis as any).document = originalDocument;
    delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
  }
});

for (const reason of ["late-forbidden", "directory-remove"]) test(
  "actual mounted cold B retracts retained A immediately after " + reason,
  async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const originalWindow = globalThis.window;
    const originalDocument = globalThis.document;
    (globalThis as any).window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) };
    (globalThis as any).document = { hidden: false, addEventListener() {}, removeEventListener() {} };
    const harness = createHarness("-" + reason);
    let root: ReactTestRenderer | undefined;
    let releaseA: (() => void) | undefined;
    let releaseB: (() => void) | undefined;
    const frame = () => {
      const json = root?.toJSON();
      return { title: text(find(json, "insights-sidebar-title")), task: text(find(json, "insights-current-task")) };
    };
    const tree = () => harness.tree(() => {});
    const update = async (action: () => void) => {
      await act(async () => { action(); root!.update(tree()); });
    };
    try {
      await act(async () => { root = create(tree()); });
      assert.equal(frame().task, "task-a");
      releaseA = harness.hold("a");
      releaseB = harness.hold("b");
      await update(() => harness.online(false));
      await update(() => harness.online(true));
      await update(() => harness.focus("b"));
      assert.equal(frame().title, "工作区 B");
      assert.equal(frame().task, "task-a");
      const reads = harness.calls.length;
      if (reason === "late-forbidden") {
        harness.deny("a");
        // No explicit tree update: the old session's real late response must repaint B.
        await act(async () => { releaseA!(); });
      } else await act(async () => { harness.remove("a"); });
      assert.equal(frame().task.trim(), "");
      assert.equal(frame().title, "工作区 B");
      assert.equal(harness.calls.length, reads, "revocation does not poll or refetch B");
      harness.fail("b");
      await act(async () => { releaseB!(); });
      assert.equal(frame().task.trim(), "");
      assert.equal(frame().title, "工作区 B");
    } finally {
      releaseA?.(); releaseB?.();
      await act(async () => { root?.unmount(); harness.dispose(); });
      (globalThis as any).window = originalWindow;
      (globalThis as any).document = originalDocument;
      delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    }
  },
);
