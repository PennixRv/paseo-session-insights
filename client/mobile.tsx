import { defineTranslations, useAgent, useHosts, useWorkspace, useWorkspaceLayout, type PluginClientContext, type PluginComposerPillItemProps, type PluginHostProps, type PluginPopoverProps } from "@getpaseo/plugin/client";
import { copyText, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import type { Target } from "../shared/metrics.ts";
import { AccountMetrics, useAccount } from "./account.tsx";
import type { AccountView } from "./account-state.ts";
import { copyFocusedSessionId, sameTarget, type SessionBinding } from "./focus.ts";
import { pillLabel, pillReadingText } from "./pill-label.ts";
import { quotaIcon, quotaPercent, quotaTone } from "./quota-display.ts";
import { createSessionDisplay, type InsightSession } from "./session.ts";
import { SidebarMetrics, useSessionMetrics } from "./sidebar.tsx";
import { MetricDivider, MetricText, metricInset, metricSection, metricSheetBottom, useMetricGrid } from "./metric-grid.tsx";
import { CopilotMetrics, useCopilot } from "./copilot.tsx";
import type { CopilotView } from "./copilot-state.ts";
import { pillIconSize } from "./pill-style.tsx";
import { QuotaMark } from "./quota-mark.tsx";
import { Capsule } from "./pill.tsx";

type Entry = SessionBinding & { session: InsightSession };

export function installInsightsPill(
  client: PluginClientContext,
  accountView: AccountView,
  copilotView: CopilotView,
  getEntry: (agentId: string) => Entry | undefined,
  subscribe: (listener: () => void) => () => void,
  getActionableEntry: (agentId: string) => Entry | undefined,
) {
  const mobile = Platform.OS === "ios" || Platform.OS === "android";
  const displays = new Map<string, ReturnType<typeof createSessionDisplay>>();
  function useEntry({ agentId, workspaceId, host }: Target & PluginHostProps) {
    const agent = useAgent(agentId);
    const entry = useSyncExternalStore(subscribe, () => getEntry(agentId));
    const name = useWorkspace(agent?.workspace ?? "", workspace => workspace.title?.trim() || workspace.name);
    const bound = entry && sameTarget(entry, host.id, { agentId, workspaceId }) ? entry : undefined;
    const verified = agent?.provider === "codex" && agent.hostId === host.id && agent.workspaceId === workspaceId;
    const codex = verified || (!agent && !!bound);
    return {
      entry: codex ? bound : undefined,
      codex,
      verified,
      name: verified ? name : undefined,
    };
  }

  function Summary(props: PluginHostProps & Target & { refreshAccount?: boolean }) {
    const { narrow, onLayout } = useMetricGrid(props.theme);
    const { entry, codex, name, verified } = useEntry(props);
    const actionable = useSyncExternalStore(subscribe, () => getActionableEntry(props.agentId));
    const toast = useToast();
    const online = useHosts().find(({ serverId }) => serverId === props.host.id)?.status;
    const offline = online !== undefined && online !== "online";
    const copilot = useCopilot(copilotView, !offline);
    const showCopilot = copilot?.state !== "disabled";
    const account = useAccount(accountView, true, props.refreshAccount === true && !!entry &&
      (online === undefined || online === "online"));
    if (!codex && !showCopilot) return <View style={{ padding: 16 }}>
      <MetricText theme={props.theme}>当前会话指标不可用</MetricText>
    </View>;
    return <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12 + metricInset, paddingTop: metricSection,
      paddingBottom: metricSheetBottom }}>
      <View onLayout={onLayout} style={{ gap: metricSection }}>
        {showCopilot && <CopilotMetrics theme={props.theme}
          reading={copilot?.state === "enabled" ? copilot : undefined} offline={offline} narrow={narrow} />}
        {showCopilot && <MetricDivider theme={props.theme} testID="insights-copilot-divider" />}
        {codex && account?.state !== "disabled" && <>
          <AccountMetrics theme={props.theme} reading={account} narrow={narrow} offline={offline} />
          <MetricDivider theme={props.theme} />
        </>}
        {codex ? <SidebarMetrics {...props} title={name ?? undefined} session={entry?.session} narrow={narrow}
          copySessionId={verified && entry && actionable === entry && entry.runtimeId && (online === undefined || online === "online") ? () => {
            void copyFocusedSessionId(entry, () => getActionableEntry(props.agentId), copyText).then(result => {
              if (result === "copied") toast.show("已复制会话 ID");
              else toast.error(result === "denied" ? "无法复制会话 ID" : "当前会话已不可用");
            });
          } : undefined} /> : <MetricText theme={props.theme}>当前会话指标不可用</MetricText>}
      </View>
    </ScrollView>;
  }

  if (typeof client.addComposerPillItem === "function") {
    // Paseo requires a contribution title; an empty translation omits the sheet header.
    const messages = defineTranslations({ resources: { en: { sheetTitle: "" } } });
    const dispose = client.addComposerPillItem({
      id: "session-insights",
      title: messages.message("sheetTitle"),
      Component: props => {
        const { entry, codex } = useEntry(props);
        const content = (frame: PluginPopoverProps) => <Summary {...frame} agentId={props.agentId} workspaceId={props.workspaceId} />;
        return codex ? <LivePill item={props} session={entry?.session} content={content} /> : null;
      },
    });

    function LivePill({ item, session, content }: {
      item: PluginComposerPillItemProps; session?: InsightSession; content: (frame: PluginPopoverProps) => React.ReactNode;
    }) {
      const { host, agentId, workspaceId, theme } = item;
      const pane = useWorkspaceLayout(workspaceId, state => state.tabs.find(tab =>
        tab.panelId === "paseo/agent" && tab.params.agentId === agentId)?.paneId);
      const surface = item.layout.compact ? "compact" : JSON.stringify([workspaceId, pane ?? agentId]);
      let display = displays.get(surface);
      if (!display) {
        display = createSessionDisplay();
        if (displays.size >= 32) displays.delete(displays.keys().next().value!);
        displays.set(surface, display);
      }
      const refresh = useWorkspaceLayout(workspaceId, state => {
        const tabs = state.tabs.filter(tab => tab.panelId === "paseo/agent" && tab.params.agentId === agentId);
        return mobile || !tabs.length || tabs.some(tab =>
          state.focusedTabId === tab.id || state.panes.some(pane => pane.activeTabId === tab.id));
      });
      const snapshot = useSessionMetrics(session, host.id, refresh, display);
      const online = useHosts().find(({ serverId }) => serverId === host.id)?.status;
      const connected = online === undefined || online === "online";
      const account = useAccount(accountView, true, connected && refresh);
      const used = useSyncExternalStore(accountView.subscribe, accountView.quota)?.used;
      const text = pillLabel(snapshot.metrics);
      const hasReading = text.ttft !== undefined || text.tps !== undefined;
      const waiting = (snapshot.metrics.ttft.state === "loading" && !hasReading) ||
        (connected && (account === undefined || account.state === "available"));
      const previousQuota = !connected || account?.state !== "enabled" || account.quota.state === "stale";
      const quota = used !== undefined ?
        `${previousQuota ? "上次读取，" : ""}七日额度已用 ${quotaPercent(used)}` : "七日额度不可用";
      const description = `${text.title}，${waiting ? "正在读取指标，" : ""}${quota}`;
      const { foregroundMuted } = theme.colors;
      const reading = pillReadingText(text, used);
      const previousPerformance = snapshot.metrics.ttft.state === "stale" || snapshot.metrics.tps.state === "stale";
      return <Capsule item={item} testID="insights-static-pill" label={description} content={item.layout.compact ? content : undefined} parts={[{
        icon: <QuotaMark used={used} color={theme.colors[quotaTone(used, !previousQuota)]} track={foregroundMuted} fresh={!previousQuota} />,
        text: reading, gap: 4,
        color: connected && !previousPerformance && !(used !== undefined && previousQuota)
          ? theme.colors.foreground : foregroundMuted,
      }]} />;
    }

    return { dispose() { dispose(); displays.clear(); }, mobile };
  }

  // Older apps expose the imperative pill, but not the mounted trigger component with visible-tab refresh.
  if (!mobile || typeof client.addComposerPill !== "function") return null;
  const legacy = new Map<string, () => void>();
  return {
    mobile,
    add(target: Target) {
      const { remove } = client.addComposerPill({
        ...target, id: "session-insights",
        button: { title: "指标", icon: quotaIcon(undefined),
          behavior: { kind: "popover", Content: props => <Summary {...props} {...target} refreshAccount /> } },
      });
      legacy.set(target.agentId, remove);
    },
    remove(agentId: string) {
      legacy.get(agentId)?.();
      legacy.delete(agentId);
    },
    dispose() {
      for (const remove of legacy.values()) remove();
      legacy.clear();
    },
  };
}
