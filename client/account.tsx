import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Text, View, useWindowDimensions } from "react-native";
import type { AccountSnapshot } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountView } from "./account-state.ts";
import { MetricPair, MetricRow, MetricText } from "./metric-grid.tsx";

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

export function AccountMetrics({ reading, theme, reserveLayout = false }: Pick<PluginSidebarItemProps, "theme"> & {
  reading: AccountSnapshot | undefined;
  reserveLayout?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const stackCell = width > 0 && width / fontScale < 275;
  const { foregroundMuted, border, statusSuccess } = theme.colors;
  const note = { color: foregroundMuted, fontSize: 11 };
  const snapshot = reading?.state === "enabled" ? reading : undefined;
  const state = reading?.state;
  const waiting = state === "missing-key" ? "尚未配置 CPA 只读凭据" : state === "forbidden" ? "CPA 拒绝读取" :
    state === "error" ? "暂时无法读取账号指标" : "正在读取";
  if (!snapshot && !reserveLayout && state !== "error") {
    return <Text style={note} accessibilityLiveRegion="polite">
      {waiting}
    </Text>;
  }
  const window = snapshot?.quota.data?.window;
  const cards = snapshot?.quota.data?.cards;
  const percent = window ? formatMetric("cache", { state: "ready", value: window.used }, true) : unavailable;
  const periods = ["今日", "七日", "30 日"] as const;
  const sectionLabels = ["额度", "订阅到期", ...periods];
  const notices = snapshot ? [snapshot.quota, snapshot.subscription, snapshot.today, snapshot.week, snapshot.month].flatMap((slot, index) =>
    slot?.state === "ready" ? [] : [`${sectionLabels[index]}${slot?.state === "stale" ? "已过期" : slot?.state === "rate-limited" ? "暂受限流" : "暂不可读"}`])
    : [waiting];
  if (cards?.incomplete) notices.push("重置卡到期信息不完整");
  const pair = (label: string, value: string, description?: string) =>
    <MetricPair theme={theme} label={label} value={value} description={description} stacked={stackCell} />;
  const row = (label: string, values: readonly string[], header = false) => {
    const spokenLabel = label === "缓存额度" ? "缓存额度（输入 Token 缓存命中率）" : label;
    const description = periods.map((period, index) => `${period} ${values[index] === unavailable ? "暂无数据" : values[index]}`);
    return (
      <View key={label} accessible accessibilityLabel={header ? "指标，今日，七日，30 日" : [spokenLabel, ...description].join("，")}
        style={{ paddingVertical: header ? 5 : 2,
          ...(header ? { marginTop: 5, borderColor: border, borderTopWidth: 1, borderBottomWidth: 1 } : {}) }}>
        <MetricRow gap={8}>
          <MetricText theme={theme} cell heading={header}>{label}</MetricText>
          {values.map((value, index) => <MetricText key={periods[index]} theme={theme} numeric cell heading={header}>{value}</MetricText>)}
        </MetricRow>
      </View>
    );
  };
  const usage = [snapshot?.today.data, snapshot?.week.data, snapshot?.month?.data];
  const rows = [
    ["Token 消耗", usage.map(v => v ? formatMetric("input", { state: "ready", value: v.tokens }, true) : unavailable)],
    ["请求数", usage.map(v => v ? v.requests.toLocaleString("en-US") : unavailable)],
    ["缓存额度", usage.map(v => v?.cache == null ? unavailable : formatMetric("cache", { state: "ready", value: v.cache }))],
  ] as const;
  const tableChars = Math.max(0, ...rows.flatMap(([, values]) => values.map(value => value.length)));
  const stacked = width > 0 && width / fontScale < Math.max(236, 86 + 3 * Math.max(44, tableChars * 7.8));
  return (
    <View testID="insights-account" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ gap: 6 }}>
      <MetricRow><MetricPair theme={theme} label="七日额度" value={window ? `${percent} 已用` : unavailable} /></MetricRow>
      <View style={{ height: 5, borderRadius: 3, backgroundColor: border, overflow: "hidden" }}>
        {window && <View style={{ height: "100%", width: `${window.used}%`, backgroundColor: statusSuccess }} />}
      </View>
      <MetricRow>
        {pair("额度重置", formatAccountTime(window?.resetAt))}
        {pair("订阅到期", formatAccountTime(snapshot?.subscription.data), `订阅到期，${snapshot?.subscription.data ?? unavailable}`)}
      </MetricRow>
      {cards && cards.count > 0 && (
        <MetricRow>
          {pair("重置卡", `${cards.count} 张`)}
          {pair("最早到期", formatAccountTime(cards.earliest), `重置卡最早到期，${cards.earliest ?? unavailable}`)}
        </MetricRow>
      )}
      {stacked ? rows.map(([label, values]) => <View key={label} style={{ borderColor: border, borderTopWidth: 1, gap: 3, paddingTop: 5 }}>
        <Text accessibilityRole="header"
          accessibilityLabel={label === "缓存额度" ? "缓存额度（输入 Token 缓存命中率）" : label}
          style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>{label}</Text>
        {periods.map((period, index) => <MetricRow key={period}>
          <MetricPair theme={theme} label={period} value={values[index]}
            description={`${period}，${values[index] === unavailable ? "暂无数据" : values[index]}`} />
        </MetricRow>)}
      </View>) : <>
        {row("指标", periods, true)}
        {rows.map(([label, values]) => row(label, values))}
      </>}
      {(reserveLayout || notices.length > 0) && <Text style={note} accessibilityLiveRegion="polite"
        accessible={notices.length > 0}>{notices.join(" · ") || "\u00a0"}</Text>}
    </View>
  );
}
