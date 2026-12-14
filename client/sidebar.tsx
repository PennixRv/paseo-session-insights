import { useHosts, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { formatMetric, stateLabels } from "../shared/format.ts";
import { detailGroups, labels, type MetricId, type SessionMetricId } from "../shared/metrics.ts";
import type { InsightSession } from "./session.ts";

const shortLabels = {
  input: "输入", output: "输出", cachedInput: "缓存输入", cache: labels.cache, compactions: "压缩", cost: "已结算",
  ttft: "首 token", tps: "输出速率", planning: "计划", inProgress: "进行", completed: "完成", cancelled: "取消",
  working: "执行", idle: "空闲", error: "出错", ended: labels.ended,
} satisfies Record<MetricId, string>;

export function useSessionMetrics(session: InsightSession, hostId: string, visible = true) {
  const snapshot = useSyncExternalStore(session.subscribe, session.current);
  const connection = useHosts().find(({ serverId }) => serverId === hostId)?.status;
  useEffect(() => {
    session.setConnected(connection === undefined || connection === "online");
  }, [session, connection]);
  useEffect(() => {
    if (!visible) return;
    session.setForeground(AppState.currentState === "active" || AppState.currentState === null);
    const detach = session.attach();
    const subscription = AppState.addEventListener("change", state => session.setForeground(state === "active"));
    return () => {
      subscription.remove();
      detach();
    };
  }, [session, visible]);
  return snapshot;
}

export function SidebarMetrics({
  theme, layout, host, session, title, copySessionId, headerAccessory, visible = true,
}: Pick<PluginSidebarItemProps, "theme" | "layout" | "host"> & {
  session: InsightSession; title: string | null; copySessionId?: () => void; headerAccessory?: ReactNode;
  visible?: boolean;
}) {
  const snapshot = useSessionMetrics(session, host.id, visible);
  const { accent, border, foreground } = theme.colors;
  const metricSize = 14;
  const metricInk = { color: foreground, opacity: 0.82 };
  const columnGap = layout.compact ? 28 : 20;
  const column = (index: number) => ({
    width: "50%" as const,
    ...(index % 2 === 0 ? { paddingRight: columnGap / 2 } : { paddingLeft: columnGap / 2 }),
  });
  const renderMetric = (id: SessionMetricId) => {
    const reading = snapshot.metrics[id];
    const value = formatMetric(id, reading, true);
    return (
      <View key={id} testID={`insights-sidebar-metric-${id}`} accessible
        accessibilityLabel={[labels[id], value, stateLabels[reading.state], reading.basis].filter(Boolean).join("，")}
        style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 5 }}>
        <Text style={{ ...metricInk, fontSize: metricSize, flexShrink: 1 }}>{shortLabels[id]}</Text>
        <Text style={{ ...metricInk, fontSize: metricSize, fontVariant: ["tabular-nums"] }}>{value}</Text>
      </View>
    );
  };
  const sessionRows = [...detailGroups[0].ids, ...detailGroups[1].ids];

  return (
    <View testID="insights-sidebar" style={{ paddingHorizontal: 8, paddingVertical: 5, gap: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text testID="insights-sidebar-title" accessibilityRole="header" numberOfLines={1}
          accessibilityLabel={snapshot.fixture ? [title, "演示数据"].filter(Boolean).join("，") : undefined}
          style={{ flex: 1, minWidth: 0, color: foreground, fontSize: 15, fontWeight: "400" }}>{title}</Text>
        {headerAccessory}
        {visible && copySessionId && <Pressable testID="insights-copy-session-id" accessibilityRole="button"
          accessibilityLabel="复制 Codex 会话 ID" onPress={copySessionId}
          style={{ width: 44, minHeight: layout.compact ? 44 : 24, alignItems: "flex-end", justifyContent: "center" }}>
          <Icon name="Copy" size={18} color={accent} />
        </Pressable>}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {sessionRows.map((id, index) => (
          <View key={id} style={[column(index), { paddingBottom: 3 }]}>{renderMetric(id)}</View>
        ))}
      </View>
      <View testID="insights-workflow-section" style={{
        borderTopColor: border, borderTopWidth: 1, paddingTop: 8, paddingBottom: 5, gap: 6 }}>
        <Text accessibilityRole="header" style={{ color: foreground, fontSize: metricSize, fontWeight: "500" }}>
          Trellis
        </Text>
        <View style={{ flexDirection: "row", gap: layout.compact ? 16 : 18 }}>
          {detailGroups[2].ids.map(id => {
            const reading = snapshot.metrics[id];
            const value = formatMetric(id, reading, true);
            return <View key={id} testID={`insights-sidebar-metric-${id}`} accessible
              accessibilityLabel={[shortLabels[id], formatMetric(id, reading), stateLabels[reading.state]].filter(Boolean).join("，")}
              style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline",
                justifyContent: "space-between", gap: 4 }}>
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: metricSize, flexShrink: 0 }}>
                {shortLabels[id]}
              </Text>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}
                style={{ color: foreground, fontSize: metricSize, flexShrink: 1, textAlign: "right", fontVariant: ["tabular-nums"] }}>
                {value}
              </Text>
            </View>;
          })}
        </View>
      </View>
    </View>
  );
}
