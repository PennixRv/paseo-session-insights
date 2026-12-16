import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { accountTitle, type AccountSnapshot } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountView } from "./account-state.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricColumns, metricRows, metricSection } from "./metric-grid.tsx";
import { quotaSegments, quotaTone } from "./quota-display.ts";

export function useAccount(view: AccountView, visible: boolean, enabled = true) {
  const reading = useSyncExternalStore(view.subscribe, view.snapshot);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expire = () => {
      clearTimeout(timer);
      view.notify();
      const delay = view.expiryDelay();
      if (Number.isFinite(delay)) timer = setTimeout(expire, Math.min(delay, 2_147_483_647));
    };
    expire();
    const subscription = AppState.addEventListener("change", state => { if (state === "active") expire(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, [view, reading]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let pending = false;
    let foreground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (!active || !foreground || pending) return;
      pending = true;
      try {
        await view.refresh(!visible);
      } finally {
        pending = false;
        if (active && foreground) timer = setTimeout(() => { void refresh(); }, view.refreshDelay());
      }
    }
    const subscription = AppState.addEventListener("change", state => {
      foreground = state === "active";
      clearTimeout(timer);
      if (foreground) void refresh();
    });
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [view, visible, enabled]);
  return reading;
}

export function AccountMetrics({ reading, theme, narrow, reserveLayout = false, headerAccessory, offline = false }: Pick<PluginSidebarItemProps, "theme"> & {
  reading: AccountSnapshot | undefined;
  narrow: boolean;
  reserveLayout?: boolean;
  headerAccessory?: ReactNode;
  offline?: boolean;
}) {
  const { colors } = theme;
  const snapshot = reading?.state === "enabled" ? reading : undefined;
  const state = reading?.state;
  const showDetails = !!snapshot || reserveLayout || state === "error" || state === "available" || state === undefined;
  const window = snapshot?.quota.data?.window;
  const cards = snapshot?.quota.data?.cards;
  const percent = window ? formatMetric("cache", { state: "ready", value: window.used }, true) : "";
  const periods = ["今日", "七日", "30 日"] as const;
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
  const data = usage.map(slot => slot?.data);
  const describeUsage = (value: string, index: number) => value ?
    `${value}${offline || usage[index]?.state === "stale" ? "，上次读数" : ""}` : "暂无数据";
  const row = (label: string, values: readonly string[], header = false) => {
    const description = periods.map((period, index) => `${period} ${describeUsage(values[index], index)}`);
    return (
      <View key={label} accessible accessibilityLabel={header ? "指标，今日，七日，30 日" : [label, ...description].join("，")}>
        <MetricRow>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ marginRight: -metricColumns }}><MetricText theme={theme}>{label}</MetricText></View>
          </View>
          {values.map((value, index) => <MetricText key={periods[index]} theme={theme} numeric cell>{value}</MetricText>)}
        </MetricRow>
      </View>
    );
  };
  const rows = [
    ["Token 消耗", data.map(v => v ? formatMetric("input", { state: "ready", value: v.tokens }, true) : "")],
    ["请求数", data.map(v => v ? v.requests.toLocaleString("en-US") : "")],
    ["缓存命中率", data.map(v => v?.cache == null ? "" : formatMetric("cache", { state: "ready", value: v.cache }))],
  ] as const;
  const oldQuota = offline || snapshot?.quota.state === "stale";
  const quotaColor = colors[quotaTone(window?.used, !oldQuota)];
  return (
    <View testID="insights-account" style={{ gap: metricSection }}>
      <View style={{ gap: metricRows }}>
        {pairRow(
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: metricRows }}>
            <MetricText theme={theme} cell heading accessibilityRole="header" testID="insights-account-title"
              accessibilityLabel={state === "missing-key" ? "ChatGPT，尚未配置 CPA 只读凭据" :
                state === "forbidden" ? "ChatGPT，CPA 拒绝读取" : undefined}>{accountTitle(reading)}</MetricText>
            {headerAccessory}
          </View>,
          showDetails ? <MetricPair theme={theme} label="七日额度" value={window ? `${percent} 已用` : ""}
            description={window ? `七日额度，${percent} 已用${oldQuota ? "，上次读数" : ""}` : undefined} /> : null,
        )}
        {window && <View testID="insights-quota-bar" aria-hidden accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", gap: 2 }}>
          {quotaSegments(window.used).map((fill, index) => <View key={index}
            style={{ flex: 1, height: 4, borderRadius: 2, overflow: "hidden" }}>
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.foregroundMuted, opacity: 0.2 }]} />
            {fill > 0 && <View style={{ height: 4, width: `${fill}%`, borderRadius: 2,
              backgroundColor: quotaColor }} />}
          </View>)}
        </View>}
      </View>
      {showDetails && <>
        <View style={{ gap: metricRows }}>
          {pairRow(timePair("额度重置", window?.resetAt, oldQuota),
            timePair("订阅到期", snapshot?.subscription.data, snapshot?.subscription.state === "stale"))}
          {cards && cards.count > 0 && pairRow(
            <MetricPair theme={theme} label="重置卡" value={`${cards.count} 张`} />,
            timePair("最早到期", cards.earliest, oldQuota),
          )}
        </View>
        <MetricDivider theme={theme} />
        {narrow ? rows.map(([label, values]) => <View key={label} style={{ gap: metricRows }}>
          <MetricText theme={theme} accessibilityRole="header">{label}</MetricText>
          {periods.map((period, index) => <MetricRow key={period}>
            <MetricPair theme={theme} label={period} value={values[index]}
              description={`${period}，${describeUsage(values[index], index)}`} />
          </MetricRow>)}
        </View>) : <View style={{ gap: metricRows }}>
          {row("指标", periods, true)}
          {rows.map(([label, values]) => row(label, values))}
        </View>}
      </>}
    </View>
  );
}
