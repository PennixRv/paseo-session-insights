import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useState, type ReactNode } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { accountTitle } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountDisplay, AccountView } from "./account-state.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricRows, metricSection } from "./metric-grid.tsx";
import { useMetricReading } from "./metric-reading.ts";
import { quotaSegments, quotaStatus, quotaStatusLabel, quotaTimePercent, quotaTone } from "./quota-display.ts";

export function useAccount(view: AccountView, visible: boolean, enabled = true) {
  return useMetricReading(view, visible, enabled);
}

function QuotaBars({ used, resetAt, theme, oldQuota, visible }: Pick<PluginSidebarItemProps, "theme"> & {
  used?: number;
  resetAt?: number;
  oldQuota: boolean;
  visible: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible || resetAt === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      const remaining = resetAt * 1000 - current;
      if (remaining > 0) timer = setTimeout(tick, Math.min(remaining, 60_000 - current % 60_000));
    };
    const app = AppState.addEventListener("change", state => {
      clearTimeout(timer);
      if (state === "active") tick();
    });
    if (AppState.currentState === "active" || AppState.currentState === null) tick();
    return () => {
      clearTimeout(timer);
      app.remove();
    };
  }, [resetAt, visible]);
  const { colors } = theme;
  const current = resetAt !== undefined && now < resetAt * 1000;
  const elapsed = current ? quotaTimePercent(resetAt, now) : undefined;
  return (
    <View style={{ gap: metricRows }}>
      {[
        { id: "insights-quota-bar", progress: current ? used : undefined, color: colors[quotaTone(used, !oldQuota)], time: false },
        { id: "insights-quota-time-bar", progress: elapsed, color: colors.accent, time: true },
      ].map(({ id, progress, color, time }) => (
        <View key={id} testID={id} aria-hidden={!time} accessibilityElementsHidden={!time}
          importantForAccessibility={time ? "auto" : "no-hide-descendants"}
          accessible={time} accessibilityRole={time ? "progressbar" : undefined}
          accessibilityLabel={time ? "七日时间进度" : undefined}
          accessibilityValue={time && elapsed !== undefined ? { min: 0, max: 100, now: Math.floor(elapsed) } : undefined}
          style={{ flexDirection: "row", gap: 2 }}>
          {quotaSegments(progress ?? 0).map((fill, index) => <View key={index}
            style={{ flex: 1, height: 4, borderRadius: 2, overflow: "hidden" }}>
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.foregroundMuted, opacity: 0.2 }]} />
            {fill > 0 && <View style={{ height: 4, width: `${fill}%`, borderRadius: 2, backgroundColor: color }} />}
          </View>)}
        </View>
      ))}
    </View>
  );
}

export function AccountMetrics({ reading, theme, narrow, headerAccessory, offline = false, visible = true }: Pick<PluginSidebarItemProps, "theme"> & {
  reading: AccountDisplay | undefined;
  narrow: boolean;
  headerAccessory?: ReactNode;
  offline?: boolean;
  visible?: boolean;
}) {
  const snapshot = reading?.state === "enabled" ? reading : undefined;
  const state = reading?.state;
  const window = snapshot?.quota.data?.window;
  const cards = snapshot?.quota.data?.cards;
  const status = quotaStatus(window?.used);
  const periods = ["今日使用", "七日使用", "月度使用"] as const;
  const periodKeys = ["today", "week", "month"] as const;
  const usageLabels = ["合计消耗", "请求计数", "缓存命中"] as const;
  const timePair = (label: string, instant?: number | string | null, previous = false) => {
    const value = formatAccountTime(instant);
    return <MetricPair theme={theme} label={label} value={value}
      description={`${label}，${value ? `${value}，北京时间${previous || offline ? "，上次读数" : ""}` : "暂无数据"}`} />;
  };
  const pairRow = (left: ReactNode, right: ReactNode) => narrow ? <>
    <MetricRow>{left}</MetricRow>
    <MetricRow>{right}</MetricRow>
  </> : <MetricRow>{left}{right}</MetricRow>;
  const usage = [snapshot?.today, snapshot?.week, snapshot?.month];
  const usageRow = (label: string, values: readonly string[], index?: number) => {
    const header = index === undefined;
    const retained = !header && (offline || usage[index]?.state === "stale");
    const description = header ? values : usageLabels.map((metric, i) => {
      const value = values[i];
      const old = retained || (i === 2 && index !== undefined && snapshot?.retainedCache?.[periodKeys[index]]);
      return `${metric} ${value ? `${value}${old ? "，上次读数" : ""}` : "暂无数据"}`;
    });
    return (
      <View key={label} accessible accessibilityRole={header ? "header" : undefined}
        testID={`insights-account-usage-${index ?? "header"}`} accessibilityLabel={[label, ...description].join("，")}>
        <MetricRow compact={narrow}>
          <MetricText theme={theme} cell>{label}</MetricText>
          {values.map((value, i) => <MetricText key={usageLabels[i]} theme={theme} numeric={!header}
            align={i === 1 ? "left" : "right"} cell>{value}</MetricText>)}
        </MetricRow>
      </View>
    );
  };
  const oldQuota = offline || snapshot?.quota.state === "stale";
  return (
    <View testID="insights-account" style={{ gap: metricSection }}>
      <View style={{ gap: metricRows }}>
        {pairRow(
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: metricRows }}>
            <MetricText theme={theme} cell heading accessibilityRole="header" testID="insights-account-title"
              accessibilityLabel={state === "missing-key" ? "ChatGPT，尚未配置 Sub2API 只读凭据" :
                state === "forbidden" ? "ChatGPT，Sub2API 拒绝读取" : undefined}>{accountTitle(reading)}</MetricText>
            {snapshot && (offline || [snapshot.quota, snapshot.subscription, ...usage].some(value => value?.state === "stale")) &&
              <MetricText theme={theme} testID="insights-account-retained">上次读数</MetricText>}
            {headerAccessory}
          </View>,
          <MetricPair theme={theme} label={quotaStatusLabel} value={status}
            description={status && oldQuota ? `${quotaStatusLabel}，${status}，上次读数` : undefined} />,
        )}
        <QuotaBars theme={theme} used={window?.used} resetAt={window?.resetAt} oldQuota={oldQuota} visible={visible} />
      </View>
      <View style={{ gap: metricRows }}>
        <MetricRow compact={narrow}>
          {timePair("额度重置", window?.resetAt, oldQuota)}
          {timePair("订阅到期", snapshot?.subscription.data, snapshot?.subscription.state === "stale")}
        </MetricRow>
        {cards && cards.count > 0 && <MetricRow compact={narrow}>
          <MetricPair theme={theme} label="重置可用" value={`${cards.count} 次`} />
          {cards.earliest && timePair("最早到期", cards.earliest, oldQuota)}
        </MetricRow>}
      </View>
      <MetricDivider theme={theme} within testID="insights-account-section-divider" />
      <View style={{ gap: metricRows }}>
        {usageRow("账户指标", usageLabels)}
        {periods.map((period, index) => {
          const data = usage[index]?.data;
          return usageRow(period, [
            data ? formatMetric("input", { state: "ready", value: data.tokens }, true) : "",
            data ? data.requests.toLocaleString("en-US") : "",
            data?.cache == null ? "" : formatMetric("cache", { state: "ready", value: data.cache }),
          ], index);
        })}
      </View>
    </View>
  );
}
