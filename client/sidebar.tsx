import { useHosts, type PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { AppState, Pressable, View, useWindowDimensions } from "react-native";
import { formatMetric, stateLabels } from "../shared/format.ts";
import { detailGroups, emptySnapshot, labels, sessionSnapshot, type SessionMetricId } from "../shared/metrics.ts";
import { retainSessionDisplay, type InsightSession, type SessionDisplay } from "./session.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricFontSize, metricRows, metricSection } from "./metric-grid.tsx";

const shortLabels = {
  input: "输入消耗", output: "输出消耗", cachedInput: "缓存输入", cache: "缓存命中", compactions: "压缩计数", cost: "结算金额",
  ttft: "首字耗时", tps: "输出速率", planning: "计划", inProgress: "进行", completed: "完成", cancelled: "取消",
} satisfies Record<SessionMetricId, string>;

const initialSnapshot: SessionDisplay = sessionSnapshot(emptySnapshot("loading"));
const getInitialSnapshot = () => initialSnapshot;
const subscribeToInitial = () => () => {};

export function useSessionMetrics(session: InsightSession | undefined, hostId: string, visible = true) {
  const snapshot = useSyncExternalStore(session?.subscribe ?? subscribeToInitial, session?.current ?? getInitialSnapshot);
  const frame = useRef<{ session?: InsightSession; input: SessionDisplay; display: SessionDisplay; previous?: SessionDisplay } | undefined>(undefined);
  if (frame.current?.input !== snapshot || frame.current.session !== session) {
    const previous = frame.current?.session !== session ? frame.current?.display : frame.current?.previous;
    frame.current = { session, input: snapshot, previous,
      display: previous ? retainSessionDisplay(snapshot, previous) : snapshot };
  }
  const connection = useHosts().find(({ serverId }) => serverId === hostId)?.status;
  useEffect(() => {
    session?.setConnected(connection === undefined || connection === "online");
  }, [session, connection]);
  useEffect(() => {
    if (!session || !visible) return;
    session.setForeground(AppState.currentState === "active" || AppState.currentState === null);
    const detach = session.attach();
    const subscription = AppState.addEventListener("change", state => session.setForeground(state === "active"));
    return () => {
      subscription.remove();
      detach();
    };
  }, [session, visible]);
  return frame.current.display;
}

export function SidebarMetrics({
  theme, layout, host, session, title, narrow, copySessionId, headerAccessory, visible = true,
}: Pick<PluginSidebarItemProps, "theme" | "layout" | "host"> & {
  session?: InsightSession; title: string | null; copySessionId?: () => void; headerAccessory?: ReactNode;
  narrow: boolean; visible?: boolean;
}) {
  const snapshot = useSessionMetrics(session, host.id, visible);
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
    return { label: shortLabels[id], value: formatMetric(id, reading), state: stateLabels[reading.state] };
  });
  const countText = taskCounts.filter(({ value }) => value).map(({ label, value }) => `${label}${value}`).join("·");

  return (
    <View testID="insights-sidebar" style={{ gap: metricSection }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: metricRows,
        paddingRight: layout.platform === "web" || layout.compact ? 44 : undefined }}>
        <MetricText theme={theme} cell heading testID="insights-sidebar-title" accessibilityRole="header"
          accessibilityLabel={snapshot.fixture ? [title, "演示数据"].filter(Boolean).join("，") : undefined}>{title}</MetricText>
        {Object.values(snapshot.metrics).some(value => value.state === "stale") &&
          <MetricText theme={theme} testID="insights-sidebar-retained">上次读数</MetricText>}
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
      <MetricDivider theme={theme} testID="insights-workflow-divider" />
      <View testID="insights-workflow-section" style={{ gap: metricRows }}>
        {[
          { label: snapshot.activeTaskDirectoryStale ? "上次任务" : "当前任务",
            value: snapshot.activeTaskDirectory, id: "insights-current-task",
            description: snapshot.activeTaskDirectoryStale
              ? `上次已核任务：${snapshot.activeTaskDirectory ?? "无"}，当前未核实`
              : snapshot.activeTaskDirectory ?? "暂无当前任务", numeric: false },
          { label: "任务进度", value: countText, id: "insights-task-counts", numeric: true,
            description: taskCounts.map(({ label, value, state }) => [label, value, state].filter(Boolean).join(" ")).join("，") },
        ].map(({ label, value, id, description, numeric }) => (
          <View key={id} style={{ flexDirection: "row", alignItems: "baseline" }}>
            <View style={{ flexBasis: "25%", minWidth: 0 }}><MetricText theme={theme}>{label}</MetricText></View>
            <View style={{ flexBasis: "75%", minWidth: 0, paddingLeft: metricRows, alignItems: "flex-end" }}>
              <MetricText theme={theme} align="left" numeric={numeric} testID={id}
                accessibilityLabel={description}>{value ?? ""}</MetricText>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}
