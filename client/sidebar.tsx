import { useHosts, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Pressable, View, useWindowDimensions } from "react-native";
import { formatMetric, stateLabels } from "../shared/format.ts";
import { detailGroups, labels, sessionMetricIds, type SessionMetricId } from "../shared/metrics.ts";
import type { InsightSession } from "./session.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricFontSize, metricRows, metricSection } from "./metric-grid.tsx";

const shortLabels = {
  input: "输入", output: "输出", cachedInput: "缓存输入", cache: "缓存命中率", compactions: "压缩", cost: "已结算",
  ttft: "首 Token 耗时", tps: "输出速率", planning: "计划", inProgress: "进行", completed: "完成", cancelled: "取消",
} satisfies Record<SessionMetricId, string>;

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
  const { connected, reading } = useSyncExternalStore(session.subscribe, session.status);
  const states = sessionMetricIds.map(id => snapshot.metrics[id].state);
  const hasPrevious = states.includes("stale");
  const note = !connected
    ? hasPrevious ? "已断开，显示上次读数" : "已断开，暂无可用读数"
    : hasPrevious
      ? reading ? "正在更新，暂留上次读数" : "部分指标显示上次读数"
      : states.every(state => state === states[0]) ? stateLabels[states[0]] : "";
  const { fontScale } = useWindowDimensions();
  const titleHeight = Math.ceil(metricFontSize(theme) * 19 / 14) * fontScale;
  const copySize = Math.min(14, titleHeight - 2);
  const canCopy = visible && !!copySessionId;
  const copyHeight = layout.compact ? Math.max(44, titleHeight) : titleHeight;
  const renderMetric = (id: SessionMetricId) => {
    const reading = snapshot.metrics[id];
    const value = formatMetric(id, reading, true);
    return <MetricPair key={id} testID={`insights-sidebar-metric-${id}`} theme={theme} label={shortLabels[id]} value={value}
      description={[labels[id], value, stateLabels[reading.state], reading.basis].filter(Boolean).join("，")} />;
  };
  const sessionRows = [...detailGroups[0].ids, ...detailGroups[1].ids];
  const taskCounts = detailGroups[2].ids.map(id => {
    const reading = snapshot.metrics[id];
    return { label: shortLabels[id], value: "value" in reading ? String(reading.value) : "—",
      state: stateLabels[reading.state] };
  });

  return (
    <View testID="insights-sidebar" style={{ gap: metricSection }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metricRows, paddingRight: canCopy ? 44 : undefined }}>
        <MetricText theme={theme} cell single heading testID="insights-sidebar-title" accessibilityRole="header"
          accessibilityLabel={snapshot.fixture ? [title, "演示数据"].filter(Boolean).join("，") : undefined}>{title}</MetricText>
        {headerAccessory}
        {canCopy && <Pressable testID="insights-copy-session-id" accessibilityRole="button"
          accessibilityLabel="复制 Codex 会话 ID" onPress={copySessionId}
          style={{ position: "absolute", right: 0, width: 44, height: copyHeight,
            top: "50%", marginTop: -copyHeight / 2,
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
      {!!note && <MetricText theme={theme} small testID="insights-sidebar-status">{note}</MetricText>}
      <MetricDivider theme={theme} />
      <View testID="insights-workflow-section" style={{ gap: metricRows }}>
        <MetricRow>
          <MetricText theme={theme} heading cell accessibilityRole="header">Trellis Task</MetricText>
          <MetricText theme={theme} numeric cell testID="insights-task-counts"
            accessibilityLabel={taskCounts.map(({ label, value, state }) => [label, value, state].filter(Boolean).join(" ")).join("，")}>
            {taskCounts.map(({ value }) => value).join("/")}
          </MetricText>
        </MetricRow>
        <MetricText theme={theme} single testID="insights-current-task">
          {`当前任务: ${snapshot.activeTaskDirectory ?? (snapshot.activeTaskDirectory === null ? "无" : "—")}`}
        </MetricText>
      </View>
    </View>
  );
}
