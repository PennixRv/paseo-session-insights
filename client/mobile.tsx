import { defineTranslations, useAgent, useHosts, useWorkspace, useWorkspaceLayout, type PluginClientContext, type PluginComposerPillItemProps, type PluginHostProps, type PluginPopoverProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import type { Target } from "../shared/metrics.ts";
import { formatMetric } from "../shared/format.ts";
import { AccountMetrics, useAccount } from "./account.tsx";
import type { AccountView } from "./account-state.ts";
import { sameTarget, type SessionBinding } from "./focus.ts";
import { pillLabel, pillReadingText, quotaIcon, readingWidth } from "./pill-label.ts";
import type { InsightSession } from "./session.ts";
import { SidebarMetrics, useSessionMetrics } from "./sidebar.tsx";
import { MetricDivider, MetricText, metricInset, metricSection, metricSheetBottom, useMetricGrid } from "./metric-grid.tsx";
import { pillIconSize, RunningRing } from "./pill-style.tsx";
import { Capsule } from "./pill.tsx";

type Entry = SessionBinding & { session: InsightSession };

export function installInsightsPill(
  client: PluginClientContext,
  accountView: AccountView,
  getEntry: (agentId: string) => Entry | undefined,
  subscribe: (listener: () => void) => () => void,
) {
  const mobile = Platform.OS === "ios" || Platform.OS === "android";
  function useEntry({ agentId, workspaceId, host }: Target & PluginHostProps) {
    const agent = useAgent(agentId);
    const entry = useSyncExternalStore(subscribe, () => getEntry(agentId));
    const name = useWorkspace(agent?.workspace ?? "", workspace => workspace.title?.trim() || workspace.name);
    const codex = agent?.provider === "codex" && agent.hostId === host.id && agent.workspaceId === workspaceId;
    return {
      entry: codex && agent.status !== "closed" && entry && sameTarget(entry, host.id, { agentId, workspaceId }) ? entry : undefined,
      codex,
      name,
    };
  }

  function Summary(props: PluginHostProps & Target & { refreshAccount?: boolean }) {
    const { narrow, onLayout } = useMetricGrid(props.theme);
    const { entry, name } = useEntry(props);
    const online = useHosts().find(({ serverId }) => serverId === props.host.id)?.status;
    const account = useAccount(accountView, true, props.refreshAccount === true && !!entry &&
      (online === undefined || online === "online"));
    if (!entry) return <View style={{ padding: 16 }}>
      <MetricText theme={props.theme}>当前会话指标不可用</MetricText>
    </View>;
    return <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12 + metricInset, paddingTop: metricSection,
      paddingBottom: metricSheetBottom }}>
      <View onLayout={onLayout} style={{ gap: metricSection }}>
        {account?.state !== "disabled" && <>
          <AccountMetrics theme={props.theme} reading={account} narrow={narrow} offline={online !== undefined && online !== "online"} />
          <MetricDivider theme={props.theme} />
        </>}
        <SidebarMetrics {...props} title={name} session={entry.session} narrow={narrow} />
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
        if (entry) return <LivePill item={props} session={entry.session} content={content} />;
        return mobile && codex
          ? <Capsule item={props} testID="insights-static-pill" label="查看账号和会话汇总" content={content} parts={[{
            icon: <Icon name="ChartNoAxesColumnIncreasing" size={pillIconSize} color={props.theme.colors.foregroundMuted} />,
            text: "指标", measureAs: readingWidth,
          }]} />
          : null;
      },
    });

    function LivePill({ item, session, content }: {
      item: PluginComposerPillItemProps; session: InsightSession; content: (frame: PluginPopoverProps) => React.ReactNode;
    }) {
      const { host, agentId, workspaceId, theme } = item;
      const refresh = useWorkspaceLayout(workspaceId, state => mobile || state.tabs.some(tab =>
        tab.panelId === "paseo/agent" && tab.params.agentId === agentId &&
        (state.focusedTabId === tab.id || state.panes.some(pane => pane.activeTabId === tab.id))));
      const snapshot = useSessionMetrics(session, host.id, refresh);
      const online = useHosts().find(({ serverId }) => serverId === host.id)?.status;
      const connected = online === undefined || online === "online";
      const account = useAccount(accountView, true, connected && refresh);
      const used = useSyncExternalStore(accountView.subscribe, accountView.quota)?.used;
      const performance = session.performance();
      const text = pillLabel(performance);
      const hasReading = text.ttft !== undefined || text.tps !== undefined;
      const waiting = (snapshot.metrics.ttft.state === "loading" && !hasReading) ||
        (connected && (account === undefined || account.state === "available"));
      if (!mobile && (waiting || (!hasReading && used === undefined))) return null;
      const previousQuota = !connected || account?.state !== "enabled" || account.quota.state === "stale";
      const quota = used !== undefined ?
        `${previousQuota ? "上次读取，" : ""}七日额度已用 ${formatMetric("cache", { state: "ready", value: used }, true)}` : "七日额度不可用";
      const previousPerformance = performance && (!connected ||
        (performance.ttft && performance.ttft !== snapshot.metrics.ttft) ||
        (performance.tps && performance.tps !== snapshot.metrics.tps));
      const description = `${text.title}${previousPerformance ? "（上次读取）" : ""}，${quota}`;
      const graphic = waiting && used === undefined ? RunningRing :
        used === undefined ? "ChartNoAxesColumnIncreasing" : quotaIcon(used);
      const { foregroundMuted } = theme.colors;
      return <Capsule item={item} testID="insights-static-pill" label={description} content={mobile ? content : undefined} parts={[{
        icon: <Icon icon={graphic} size={pillIconSize} color={foregroundMuted} />,
        text: pillReadingText(text, mobile),
        measureAs: readingWidth,
      }]} />;
    }

    return { dispose, mobile };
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
