import { useHosts, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Pressable, View, useWindowDimensions } from "react-native";
import { formatMetric, stateLabels } from "../shared/format.ts";
import { detailGroups, labels, type MetricId, type SessionMetricId } from "../shared/metrics.ts";
import type { InsightSession } from "./session.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricFontSize, metricRows, metricSection } from "./metric-grid.tsx";

const shortLabels = {
  input: "输入", output: "输出", cachedInput: "缓存输入", cache: "缓存命中率", compactions: "压缩", cost: "已结算",
  ttft: "首 Token 耗时", tps: "输出速率", planning: "计划", inProgress: "进行", completed: "完成", cancelled: "取消",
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
  theme, layout, host, session, title, narrow, copySessionId, headerAccessory, visible = true,
}: Pick<PluginSidebarItemProps, "theme" | "layout" | "host"> & {
  session: InsightSession; title: string | null; copySessionId?: () => void; headerAccessory?: ReactNode;
  narrow: boolean; visible?: boolean;
}) {
  const snapshot = useSessionMetrics(session, host.id, visible);
  const { fontScale } = useWindowDimensions();
  const titleHeight = Math.ceil(metricFontSize(theme) * 19 / 14) * fontScale;
  const copySize = Math.min(18, titleHeight - 2);
  const canCopy = visible && !!copySessionId;
  const copyHeight = layout.compact ? Math.max(44, titleHeight) : titleHeight;
  const copyOffset = Math.max(0, (copyHeight - titleHeight) / 2 - metricSection);
  const renderMetric = (id: SessionMetricId, short = false) => {
    const reading = snapshot.metrics[id];
    const value = formatMetric(id, reading, true);
    return <MetricPair key={id} testID={`insights-sidebar-metric-${id}`} theme={theme} label={shortLabels[id]} value={value}
      description={[short ? shortLabels[id] : labels[id], short ? formatMetric(id, reading) : value,
        stateLabels[reading.state], reading.basis].filter(Boolean).join("，")} />;
  };
  const sessionRows = [...detailGroups[0].ids, ...detailGroups[1].ids];

  return (
    <View testID="insights-sidebar" style={{ gap: metricSection }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metricRows, paddingRight: canCopy ? 44 : undefined }}>
        <MetricText theme={theme} cell single heading testID="insights-sidebar-title" accessibilityRole="header"
          accessibilityLabel={snapshot.fixture ? [title, "演示数据"].filter(Boolean).join("，") : undefined}>{title}</MetricText>
        {headerAccessory}
        {canCopy && <Pressable testID="insights-copy-session-id" accessibilityRole="button"
          accessibilityLabel="复制 Codex 会话 ID" onPress={copySessionId}
          style={{ position: "absolute", right: 0, width: 44, height: copyHeight,
            top: "50%", marginTop: -copyHeight / 2 - copyOffset, paddingTop: 2 * copyOffset,
            alignItems: "flex-end", justifyContent: "center" }}>
          {({ hovered, focused, pressed }: { hovered?: boolean; focused?: boolean; pressed: boolean }) =>
            <Icon name="Copy" size={copySize}
              color={hovered || focused || pressed ? theme.colors.accent : theme.colors.foregroundMuted} />}
        </Pressable>}
      </View>
      <View style={{ gap: metricRows }}>
        {narrow ? sessionRows.map(id => <MetricRow key={id}>{renderMetric(id)}</MetricRow>)
          : sessionRows.filter((_, i) => i % 2 === 0).map((id, i) =>
            <MetricRow key={id}>{renderMetric(id)}{renderMetric(sessionRows[i * 2 + 1])}</MetricRow>)}
      </View>
      <MetricDivider theme={theme} />
      <View testID="insights-workflow-section" style={{ gap: metricSection }}>
        <MetricText theme={theme} heading accessibilityRole="header">Trellis Task Status</MetricText>
        {narrow ? <View style={{ gap: metricRows }}>
          <MetricRow>{detailGroups[2].ids.slice(0, 2).map(id => renderMetric(id, true))}</MetricRow>
          <MetricRow>{detailGroups[2].ids.slice(2).map(id => renderMetric(id, true))}</MetricRow>
        </View> : <MetricRow>{detailGroups[2].ids.map(id => renderMetric(id, true))}</MetricRow>}
      </View>
    </View>
  );
}
