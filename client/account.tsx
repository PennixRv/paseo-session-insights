import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { AppState, View } from "react-native";
import { accountTitle, type AccountSnapshot } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountView } from "./account-state.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricColumns, metricRows, metricSection } from "./metric-grid.tsx";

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

const unavailable = "—";

export function AccountMetrics({ reading, theme, narrow, reserveLayout = false, headerAccessory, offline = false }: Pick<PluginSidebarItemProps, "theme"> & {
  reading: AccountSnapshot | undefined;
  narrow: boolean;
  reserveLayout?: boolean;
  headerAccessory?: ReactNode;
  offline?: boolean;
}) {
  const { border, statusSuccess } = theme.colors;
  const snapshot = reading?.state === "enabled" ? reading : undefined;
  const state = reading?.state;
  const waiting = state === "missing-key" ? "尚未配置 CPA 只读凭据" : state === "forbidden" ? "CPA 拒绝读取" :
    state === "error" ? "暂时无法读取账号指标" : state === undefined || state === "available" ? "正在读取账号指标…" : null;
  const showDetails = !!snapshot || reserveLayout || state === "error" || state === "available" || state === undefined;
  const window = snapshot?.quota.data?.window;
  const cards = snapshot?.quota.data?.cards;
  const percent = window ? formatMetric("cache", { state: "ready", value: window.used }, true) : unavailable;
  const periods = ["今日", "七日", "30 日"] as const;
  const sectionLabels = ["额度", "订阅到期", ...periods];
  const notices = snapshot ? [snapshot.quota, snapshot.subscription, snapshot.today, snapshot.week, snapshot.month].flatMap((slot, index) =>
    slot?.state === "ready" ? [] : [`${sectionLabels[index]}${slot?.state === "stale" ? "已过期" : slot?.state === "rate-limited" ? "暂受限流" : "暂不可读"}`])
    : waiting ? [waiting] : [];
  if (cards?.incomplete) notices.push("重置卡到期信息不完整");
  if (offline && snapshot) notices.unshift("离线 · 上次读数");
  const timePair = (label: string, instant?: number | string | null) => {
    const value = formatAccountTime(instant);
    return <MetricPair theme={theme} label={label} value={value}
      description={`${label}，${value === unavailable ? "暂无数据" : `${value}，北京时间`}`} />;
  };
  const pairRow = (left: ReactNode, right: ReactNode) => narrow ? <>
    <MetricRow>{left}</MetricRow>
    <MetricRow>{right}</MetricRow>
  </> : <MetricRow>{left}{right}</MetricRow>;
  const row = (label: string, values: readonly string[], header = false) => {
    const description = periods.map((period, index) => `${period} ${values[index] === unavailable ? "暂无数据" : values[index]}`);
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
  const usage = [snapshot?.today.data, snapshot?.week.data, snapshot?.month?.data];
  const rows = [
    ["Token 消耗", usage.map(v => v ? formatMetric("input", { state: "ready", value: v.tokens }, true) : unavailable)],
    ["请求数", usage.map(v => v ? v.requests.toLocaleString("en-US") : unavailable)],
    ["缓存命中率", usage.map(v => v?.cache == null ? unavailable : formatMetric("cache", { state: "ready", value: v.cache }))],
  ] as const;
  return (
    <View testID="insights-account" style={{ gap: metricSection }}>
      <View style={{ gap: metricRows }}>
        {pairRow(
          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: metricRows }}>
            <MetricText theme={theme} cell heading accessibilityRole="header" testID="insights-account-title">{accountTitle(reading)}</MetricText>
            {headerAccessory}
          </View>,
          showDetails ? <MetricPair theme={theme} label="七日额度" value={window ? `${percent} 已用` : unavailable} /> : null,
        )}
        {showDetails && <View style={{ height: 4, borderRadius: 2, backgroundColor: border, overflow: "hidden" }}>
          {window && <View style={{ height: "100%", width: `${window.used}%`, backgroundColor: statusSuccess }} />}
        </View>}
      </View>
      {showDetails && <>
        <View style={{ gap: metricRows }}>
          {pairRow(timePair("额度重置", window?.resetAt), timePair("订阅到期", snapshot?.subscription.data))}
          {cards && cards.count > 0 && pairRow(
            <MetricPair theme={theme} label="重置卡" value={`${cards.count} 张`} />,
            timePair("最早到期", cards.earliest),
          )}
        </View>
        <MetricDivider theme={theme} />
        {narrow ? rows.map(([label, values]) => <View key={label} style={{ gap: metricRows }}>
          <MetricText theme={theme} accessibilityRole="header">{label}</MetricText>
          {periods.map((period, index) => <MetricRow key={period}>
            <MetricPair theme={theme} label={period} value={values[index]}
              description={`${period}，${values[index] === unavailable ? "暂无数据" : values[index]}`} />
          </MetricRow>)}
        </View>) : <View style={{ gap: metricRows }}>
          {row("指标", periods, true)}
          {rows.map(([label, values]) => row(label, values))}
        </View>}
      </>}
      {notices.length > 0 && <MetricText theme={theme} small accessibilityLiveRegion="polite">{notices.join(" · ")}</MetricText>}
    </View>
  );
}
