import { createElement, Profiler } from "react";
import { PluginClientStateProvider, PluginComposersProvider, PluginWorkspaceLayoutProvider } from "@getpaseo/plugin/client/host";
import contribute from "../../index.client.tsx";
import { emptySnapshot } from "../../shared/metrics.ts";
import { fixtureSnapshot } from "../../server/fixture.ts";
import { copied, TestHosts } from "./render-host.tsx";

export function createHarness(namespace = "") {
  const listeners = new Set<() => void>();
  const composerListeners = new Set<() => void>();
  let focused: string | undefined = "a";
  let missingAgent = false;
  let hosts = [{ serverId: "host", status: "online" }];
  const agents: Record<string, any> = {};
  const workspaces: Record<string, any> = {};
  const handles: Record<string, any[]> = {};
  const readings: Record<string, any> = {};
  const pending = new Map<string, Promise<void>>();
  for (const [id, value] of [["a", 100], ["b", 200], ["c", 300]] as const) {
    agents[id] = { id, provider: "codex", status: "idle", hostId: "host", workspaceId: id,
      workspace: id, cwd: "/project-" + id + namespace, runtimeInfo: { sessionId: "thread-" + id + namespace } };
    workspaces[id] = { id, name: "工作区 " + id.toUpperCase() };
    handles[id] = [{ context: "agent", agent: { id, provider: "codex" } }];
    readings[id] = { ...fixtureSnapshot(value), activeTaskDirectory: "task-" + id };
  }
  const empty: any[] = [];
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const source = {
    subscribe, hosts: () => hosts,
    getAgent: (id: string) => missingAgent ? null : agents[id] ?? null,
    getWorkspace: (id: string) => workspaces[id] ?? null,
    getProject: () => null, getTerminal: () => null,
    getSnapshot: () => ({ agents: Object.values(agents), workspaces: Object.values(workspaces), projects: [], terminals: [] }),
  };
  const composers = {
    subscribe(_selector: unknown, listener: () => void) {
      composerListeners.add(listener);
      return () => { composerListeners.delete(listener); };
    },
    resolve: (selector: any) => handles[selector.agentId ?? focused] ?? empty,
  };
  const layouts = Object.fromEntries(Object.keys(agents).map(id => [id, {
    get: () => ({ tabs: [{ id, panelId: "paseo/agent", params: { agentId: id }, paneId: "main" }],
      focusedTabId: id, panes: [{ activeTabId: id }] }),
    subscribe,
  }]));
  // SDK selectors require stable layout snapshots.
  for (const layout of Object.values(layouts)) { const value = layout.get(); layout.get = () => value; }
  const layoutSource = { layout: (id: string) => layouts[id] };
  let directory: any;
  let footer: any;
  let pill: any;
  const calls: string[] = [];
  const noRegistration = () => () => {};
  const client: any = {
    composers: composers.resolve,
    rpc: async (contract: any, input: any) => {
      calls.push(contract.name + ":" + (input.agentId ?? "account"));
      if (contract.name === "insights.account" || contract.name === "insights.copilot") return { state: "disabled" };
      if (contract.name === "insights.snapshot.v2") {
        await pending.get(input.agentId);
        return readings[input.agentId];
      }
      throw Error("unexpected RPC: " + contract.name);
    },
    paseo: { agents: {
      ref: () => ({ address: { serverId: "host" } }),
      list: async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null },
        subscription: { subscribe(observer: any) {
          directory = observer;
          observer.snapshot({ entries: Object.values(agents).map(agent => ({ agent })),
            pageInfo: { hasMore: false, nextCursor: null } });
          return () => {};
        }, release: async () => {} } }),
    } },
    addSidebarFooterItem: (item: any) => { footer = item.Component; return () => {}; },
    addComposerPillItem: (item: any) => { if (item.id === "session-insights") pill = item.Component; return () => {}; },
    addScreen: noRegistration, addCommandCenterItem: noRegistration,
  };
  const dispose = contribute(client);
  const theme = { colors: { foreground: "#eeeeee", foregroundMuted: "#999999", accent: "#aabbcc",
    border: "#333333", surface0: "#111111", surface1: "#222222", surface2: "#333333", success: "#00ff00",
    warning: "#ffff00", danger: "#ff0000" }, fontSize: { base: 14, sm: 12 } };
  const props: any = { theme, host: { id: "host" }, layout: { platform: "web", compact: false } };
  const emit = () => { for (const callback of [...listeners, ...composerListeners]) callback(); };
  const tree = (onCommit: () => void, mountKey = 0) => <TestHosts source={source}>
    <PluginClientStateProvider source={source}>
      <PluginComposersProvider source={composers}>
        <PluginWorkspaceLayoutProvider source={layoutSource as any}>
          <Profiler id="actual-plugin-surfaces" onRender={onCommit}>
            {createElement(footer, { ...props, key: "footer-" + mountKey })}
            {focused && createElement(pill, { ...props, agentId: focused, workspaceId: focused, key: "pill-" + mountKey })}
          </Profiler>
        </PluginWorkspaceLayoutProvider>
      </PluginComposersProvider>
    </PluginClientStateProvider>
  </TestHosts>;
  return {
    tree, calls, copied, dispose,
    focus(id?: string) { focused = id; emit(); },
    gap(value: boolean) { missingAgent = value; emit(); },
    rename(id: string, name: string) { workspaces[id] = { ...workspaces[id], name }; emit(); },
    online(value: boolean) { hosts = [{ serverId: "host", status: value ? "online" : "offline" }]; emit(); },
    endTask(id: string) { readings[id] = { ...readings[id], activeTaskDirectory: null }; },
    deny(id: string) { readings[id] = emptySnapshot("forbidden"); },
    fail(id: string) { readings[id] = emptySnapshot("error"); },
    hold(id: string) {
      let release!: () => void;
      pending.set(id, new Promise<void>(resolve => { release = resolve; }));
      return () => { pending.delete(id); release(); };
    },
    remove(id: string) {
      delete agents[id];
      directory.update({ type: "agent_update", payload: { kind: "remove", agentId: id } });
      emit();
    },
  };
}
