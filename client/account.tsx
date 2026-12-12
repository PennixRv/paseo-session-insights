import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Text, View, useWindowDimensions } from "react-native";
import type { AccountSnapshot } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountView } from "./account-state.ts";

export function useAccount(view: AccountView, visible: boolean, enabled = true) {
  const reading = useSyncExternalStore(view.subscribe, view.snapshot);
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
  const { foreground, foregroundMuted, border, statusSuccess } = theme.colors;
  const ink = { color: foreground, opacity: 0.82, fontSize: 14, fontWeight: "400" as const };
  const numeric = { ...ink, fontVariant: ["tabular-nums" as const], textAlign: "right" as const };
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
  const percent = window ? `${Number(window.used.toFixed(2))}%` : unavailable;
  const sectionLabels = ["额度", "订阅到期", "今日", "七日"];
  const notices = snapshot ? [snapshot.quota, snapshot.subscription, snapshot.today, snapshot.week].flatMap(({ state }, index) =>
    state === "ready" ? [] : [`${sectionLabels[index]}${state === "stale" ? "已过期" : state === "rate-limited" ? "暂受限流" : "暂不可读"}`])
    : [waiting];
  if (cards?.incomplete) notices.push("重置卡到期信息不完整");
  const pair = (label: string, value: string, description = `${label}，${value}`, fullWidth = false) => {
    const vertical = stackCell && !fullWidth;
    return (
      <View accessible accessibilityLabel={description}
        style={{ flex: fullWidth ? undefined : 1, minWidth: 0, gap: 3, justifyContent: "space-between",
          flexDirection: vertical ? "column" : "row", alignItems: vertical ? "flex-start" : "baseline" }}>
        <Text style={{ ...ink, flexShrink: 1 }}>{label}</Text>
        <Text style={numeric}>{value}</Text>
      </View>
    );
  };
  const row = (label: string, current: string, history: string, header = false) => {
    const opacity = header ? 0.94 : ink.opacity;
    return (
      <View key={label} accessible accessibilityLabel={header ? "指标，今日，七日" : `${label}，今日 ${current}，七日 ${history}`}
        style={{ flexDirection: "row", alignItems: "baseline", gap: 5, paddingVertical: 2,
          ...(header ? { paddingTop: 5, borderColor: border, borderTopWidth: 1, borderBottomWidth: 1 } : {}) }}>
        <Text style={{ ...ink, opacity, flex: 1, minWidth: 0 }}>{label}</Text>
        <Text style={{ ...numeric, opacity, width: "30%" }}>{current}</Text>
        <Text style={{ ...numeric, opacity, width: "30%" }}>{history}</Text>
      </View>
    );
  };
  const usage = [snapshot?.today.data, snapshot?.week.data] as const;
  const rows = [
    ["Token 消耗", ...usage.map(v => v ? formatMetric("input", { state: "ready", value: v.tokens }, true) : unavailable)],
    ["请求数", ...usage.map(v => v ? v.requests.toLocaleString("en-US") : unavailable)],
    ["输入缓存命中", ...usage.map(v => v?.cache == null ? unavailable : formatMetric("cache", { state: "ready", value: v.cache }))],
  ];
  const pairStyle = { flexDirection: "row" as const, gap: 8 };
  return (
    <View testID="insights-account" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ gap: 5 }}>
      {pair("七日额度", window ? `${percent} 已用` : unavailable, undefined, true)}
      <View style={{ height: 5, borderRadius: 3, backgroundColor: border, overflow: "hidden" }}>
        {window && <View style={{ height: "100%", width: `${window.used}%`, backgroundColor: statusSuccess }} />}
      </View>
      <View style={pairStyle}>
        {pair("额度重置", formatAccountTime(window?.resetAt))}
        {pair("订阅到期", formatAccountTime(snapshot?.subscription.data), `订阅到期，${snapshot?.subscription.data ?? unavailable}`)}
      </View>
      {cards && cards.count > 0 && (
        <View style={pairStyle}>
          {pair("重置卡", `${cards.count} 张`)}
          {pair("最早到期", formatAccountTime(cards.earliest), `重置卡最早到期，${cards.earliest ?? unavailable}`)}
        </View>
      )}
      {row("指标", "今日", "七日", true)}
      {rows.map(([label, current, history]) => row(label, current, history))}
      {(reserveLayout || notices.length > 0) && <Text style={note} accessibilityLiveRegion="polite"
        accessible={notices.length > 0}>{notices.join(" · ") || "\u00a0"}</Text>}
    </View>
  );
}
