import { useAgent, useComposers, useHosts, useWorkspace, type PluginClientContext, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { AccountMetrics, useAccount } from "./client/account.tsx";
import { accountCache } from "./client/account-state.ts";
import { copyFocusedSessionId, findFocusedAgent, sameTarget, sessionBindingKey, type SessionBinding } from "./client/focus.ts";
import { installCollaboration } from "./client/collaboration.tsx";
import { installInsightsPill } from "./client/mobile.tsx";
import { createSession, createSessionDisplay, type InsightSession } from "./client/session.ts";
import { SidebarMetrics } from "./client/sidebar.tsx";
import { sessionInsightsRpc } from "./shared/metrics.ts";
import { accountRpc } from "./shared/account.ts";
import { MetricDivider, MetricText, metricInset, metricSection, useMetricGrid } from "./client/metric-grid.tsx";
import { CopilotMetrics, useCopilot } from "./client/copilot.tsx";
import { createCopilotView } from "./client/copilot-state.ts";
import { copilotRpc } from "./shared/copilot.ts";
import { observeAgentDirectory } from "./client/directory.ts";

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();
  const footerDisplay = createSessionDisplay();
  let footerHasSession = false;
  const entries = new Map<string, SessionBinding & { session: InsightSession; closed: boolean }>();
  let directoryReady = false;
  const getEntry = (id: string) => entries.get(id);
  const getActionableEntry = (id: string) => {
    const entry = directoryReady ? entries.get(id) : undefined;
    return entry?.session.status().linked && entry.session.status().connected ? entry : undefined;
  };
  function focusedEntry(serverId: string) {
    const id = findFocusedAgent(client.composers, entries.keys());
    const entry = id === null ? undefined : getEntry(id);
    return entry?.serverId === serverId ? entry : undefined;
  }
  const accountView = accountCache.attach(statusOnly => client.rpc(accountRpc, statusOnly ? { statusOnly: true } : {}));
  const copilotView = createCopilotView(() => client.rpc(copilotRpc, {}));
  void accountView.probe();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const notify = () => { for (const listener of listeners) listener(); };
  const pill = installInsightsPill(client, accountView, copilotView, getEntry, subscribe, getActionableEntry);
  const collaboration = installCollaboration(client, getEntry, subscribe);

  function Footer(props: PluginSidebarItemProps) {
    const { narrow, onLayout } = useMetricGrid(props.theme);
    const showAccount = useSyncExternalStore(accountView.subscribe, () => accountView.showAccount);
    const compact = props.layout.compact || props.layout.platform !== "web";
    const toast = useToast();
    const hostStatus = useHosts().find(({ serverId }) => serverId === props.host.id)?.status;
    const offline = hostStatus !== undefined && hostStatus !== "online";
    const copilotReading = useCopilot(copilotView, !offline);
    const copilot = copilotReading?.state === "enabled" ? copilotReading : undefined;
    const account = useAccount(accountView, true, !offline && (!compact || showAccount));
    const [focused] = useComposers({ focused: true });
    const entry = useSyncExternalStore(subscribe, () => focused ? focusedEntry(props.host.id) : undefined);
    const eligible = useSyncExternalStore(subscribe, () => directoryReady);
    const agent = useAgent(entry?.agentId ?? "");
    const workspaceName = useWorkspace(agent?.workspace ?? "", workspace => workspace.title?.trim() || workspace.name);
    const hasSession = !!entry && !!agent && agent.provider === "codex" &&
      sameTarget(entry, agent.hostId, { agentId: agent.id, workspaceId: agent.workspaceId });
    if (focused) footerHasSession = focused.context === "agent" && focused.agent.provider === "codex";
    const showSession = hasSession || footerHasSession;
    const enabled = account?.state !== "disabled";
    const showCopilot = copilotReading?.state !== "disabled";
    const compactPair = compact && enabled;
    const accountVisible = compact ? compactPair && showAccount : enabled;
    if (!showCopilot && !showSession && !enabled) return null;
    const topDivider = <MetricDivider theme={props.theme} testID="insights-top-divider" />;
    const sessionVisible = !compact || !accountVisible;
    const switcher = (fromAccount: boolean) => compactPair && <Pressable testID="insights-account-toggle"
      accessibilityRole="button" accessibilityLabel={fromAccount ? "切换到会话指标" : "切换到账号指标"}
      onPress={() => { accountView.showAccount = !fromAccount; }}
      style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
      <Icon name="ArrowLeftRight" size={18} color={props.theme.colors.accent} />
    </Pressable>;
    const accountPanel = (accountVisible || compactPair) &&
      <AccountMetrics {...props} reading={account} narrow={narrow} offline={offline} visible={accountVisible}
        headerAccessory={switcher(true)} />;
    const sessionPanel = showSession ? <SidebarMetrics {...props} title={hasSession ? workspaceName : null}
      session={hasSession ? entry.session : undefined} narrow={narrow} visible={sessionVisible} displayFrame={footerDisplay}
      copySessionId={hasSession && props.layout.platform === "web" && entry.runtimeId && eligible && !offline ? () => {
        void copyFocusedSessionId(entry, () => {
          const focused = focusedEntry(props.host.id);
          return focused && getActionableEntry(focused.agentId) === focused ? focused : undefined;
        }, copyText).then(result => {
          if (result === "copied") toast.show("已复制会话 ID");
          else toast.error(result === "denied" ? "无法复制会话 ID" : "当前会话已不可用");
        });
      } : undefined}
      headerAccessory={switcher(false)} />
      : compactPair && <View style={{
        flexDirection: "row", minHeight: 58, alignItems: "center", justifyContent: "space-between" }}>
        <MetricText theme={props.theme}>没有当前会话</MetricText>
        {switcher(false)}
      </View>;
    if (compactPair) {
      // Both natural heights contribute to layout. Only the selected panel can be seen or interacted with.
      const panel = (visible: boolean, overlapping: boolean, content: typeof accountPanel | typeof sessionPanel) => (
        <View testID={visible ? "insights-visible-panel" : undefined}
          pointerEvents={visible ? "auto" : "none"} accessibilityElementsHidden={!visible}
          importantForAccessibility={visible ? "auto" : "no-hide-descendants"} aria-hidden={!visible}
          style={{ width: "100%", flexShrink: 0, marginLeft: overlapping ? "-100%" : 0, opacity: visible ? 1 : 0 }}>
          {content}
        </View>
      );
      return <View style={{ marginHorizontal: metricInset }}>
        {topDivider}
        <View onLayout={onLayout} style={{ paddingTop: metricSection, gap: metricSection }}>
          {showCopilot && <>
            <CopilotMetrics theme={props.theme} reading={copilot} offline={offline} narrow={narrow} />
            <MetricDivider theme={props.theme} testID="insights-copilot-divider" />
          </>}
          <View testID="insights-compact-panels" style={{ flexDirection: "row", alignItems: "flex-start" }}>
            {panel(accountVisible, false, accountPanel)}
            {panel(sessionVisible, true, sessionPanel)}
          </View>
        </View>
      </View>;
    }
    // Reclaim only the host footer's two-pixel row gap; keep the icon row's own inset.
    return <View style={{ marginHorizontal: metricInset, marginBottom: compact ? undefined : -2 }}>
      {topDivider}
      <View onLayout={onLayout} style={{ paddingTop: metricSection, gap: metricSection }}>
        {showCopilot && <CopilotMetrics theme={props.theme} reading={copilot} offline={offline} narrow={narrow} />}
        {showCopilot && (accountVisible || showSession) &&
          <MetricDivider theme={props.theme} testID="insights-copilot-divider" />}
        {accountPanel}
        {accountVisible && showSession && <MetricDivider theme={props.theme} />}
        {sessionPanel}
      </View>
      {!compact && <View pointerEvents="none" style={{ position: "absolute", bottom: -3, left: 0, right: 0 }}>
        <MetricDivider theme={props.theme} testID="insights-footer-divider" />
      </View>}
    </View>;
  }

  const unregisterFooter = pill?.mobile ? null : client.addSidebarFooterItem({
    id: "session-insights",
    title: "会话指标",
    Component: Footer,
  });
  const remove = (id: string, forget = true) => {
    collaboration.remove(id, forget);
    pill?.remove?.(id);
    entries.get(id)?.session.dispose(forget);
    entries.delete(id);
  };
  const upsert = (agent: {
    id: string; provider: string; status: string; workspaceId?: string | null;
    cwd?: string | null; archivedAt?: string | null; runtimeInfo?: { sessionId?: string | null } | null;
  }) => {
    if (lifetime.signal.aborted) return;
    if (agent.provider !== "codex" || !agent.workspaceId || agent.archivedAt) {
      remove(agent.id);
      return;
    }
    const runtimeId = agent.runtimeInfo?.sessionId ?? null;
    if (agent.status === "closed" && !runtimeId) {
      remove(agent.id);
      return;
    }
    const serverId = client.paseo.agents.ref(agent.id).address.serverId;
    if (!serverId) {
      remove(agent.id);
      return;
    }
    const target = { workspaceId: agent.workspaceId, agentId: agent.id };
    const root = agent.cwd ?? null;
    const binding = runtimeId ? sessionBindingKey({ ...target, serverId, runtimeId, root }) : undefined;
    const running = agent.status === "running";
    const closed = agent.status === "closed";
    const existing = entries.get(agent.id);
    if (existing && sameTarget(existing, serverId, { agentId: agent.id, workspaceId: agent.workspaceId })) {
      const rebound = existing.runtimeId !== runtimeId || existing.root !== root;
      if (rebound || existing.closed !== closed) {
        const bindingEntry = { ...existing, runtimeId, root, closed };
        entries.set(agent.id, bindingEntry);
        if (rebound) existing.session.invalidate(binding);
      }
      if (agent.status === "closed") collaboration.remove(agent.id);
      else collaboration.set(entries.get(agent.id) ?? existing);
      if (!directoryReady) existing.session.setConnected(true);
      existing.session.setRunning(running);
      return;
    }
    remove(agent.id);
    const session = createSession(() => client.rpc(sessionInsightsRpc, {
      ...target, expectedThreadId: entries.get(agent.id)?.runtimeId ?? null,
    }), Date.now, binding);
    session.setRunning(running);
    const entry = { ...target, serverId, session, runtimeId, root, closed };
    entries.set(agent.id, entry);
    pill?.add?.(target);
    if (agent.status !== "closed") collaboration.set(entry);
  };

  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 1_000;
  let stopDirectory: (() => void) | undefined;
  function retryDirectory() {
    if (lifetime.signal.aborted || retry) return;
    stopDirectory?.();
    stopDirectory = undefined;
    directoryReady = false;
    for (const { session } of entries.values()) {
      session.setConnected(false);
    }
    notify();
    retry = setTimeout(() => {
      retry = undefined;
      observeDirectory();
    }, delay);
    delay = Math.min(delay * 2, 30_000);
  }
  function observeDirectory() {
    // Collaborators use background workspaces but can be the focused Agent after navigation.
    stopDirectory = observeAgentDirectory(client.paseo.agents, lifetime.signal, snapshot => {
      delay = 1_000;
      const ids = new Set(snapshot.map(agent => agent.id));
      for (const id of entries.keys()) if (!ids.has(id)) remove(id);
      for (const agent of snapshot) upsert(agent);
      directoryReady = true;
      notify();
    }, update => {
      if (!directoryReady) return;
      if (update.kind === "upsert") upsert(update.agent);
      else remove(update.agentId);
      notify();
    }, retryDirectory, () => {
      directoryReady = false;
      for (const { session } of entries.values()) session.setConnected(false);
      notify();
    });
  }
  observeDirectory();
  return () => {
    lifetime.abort();
    clearTimeout(retry);
    stopDirectory?.();
    accountView.dispose();
    copilotView.dispose();
    unregisterFooter?.();
    for (const id of entries.keys()) remove(id, false);
    collaboration.dispose();
    pill?.dispose();
    notify();
    listeners.clear();
  };
}
