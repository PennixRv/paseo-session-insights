import type { PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { accountTitle, type AccountSnapshot } from "../shared/account.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { AccountView } from "./account-state.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricColumns, metricRows, metricSection } from "./metric-grid.tsx";
import { quotaPercent, quotaSegments, quotaTimePercent, quotaTone } from "./quota-display.ts";

export function useAccount(view: AccountView, visible: boolean, enabled = true) {
  const reading = useSyncExternalStore(view.subscribe, view.snapshot);
  useEffect(() => observeAccount(view, enabled, visible), [view, visible, enabled]);
  return reading;
}

const schedulers = new WeakMap<AccountView, (enabled: boolean, visible: boolean) => () => void>();

function observeAccount(view: AccountView, enabled: boolean, visible: boolean) {
  let attach = schedulers.get(view);
  if (!attach) {
    const surfaces = new Map<object, "full" | "probe" | "retained">();
    let foreground = AppState.currentState !== "background" && AppState.currentState !== "inactive";
    let nextRead = 0;
    let pending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (!foreground || !surfaces.size) return;
      const refresh = !pending && [...surfaces.values()].some(mode => mode !== "retained");
      const delay = Math.min(view.expiryDelay(), refresh ? Math.max(0, nextRead - Date.now()) : Infinity);
      if (Number.isFinite(delay)) timer = setTimeout(tick, Math.min(delay, 2_147_483_647));
    };
    const tick = () => {
      const reads = [...surfaces.values()];
      if (!foreground || !reads.length) return;
      view.notify();
      if (pending || Date.now() < nextRead || reads.every(mode => mode === "retained")) return;
      pending = true;
      void view.refresh(!reads.includes("full")).finally(() => {
        pending = false;
        nextRead = Date.now() + view.refreshDelay();
        schedule();
      });
    };
    const detach = view.subscribe(schedule);
    const app = AppState.addEventListener("change", state => {
      foreground = state === "active";
      nextRead = 0;
      schedule();
    });
    attach = (enabled, visible) => {
      const key = {};
      surfaces.set(key, enabled ? visible ? "full" : "probe" : "retained");
      if (enabled) nextRead = 0;
      schedule();
      return () => {
        surfaces.delete(key);
        schedule();
        if (!surfaces.size) {
          detach();
          app.remove();
          schedulers.delete(view);
        }
      };
    };
    schedulers.set(view, attach);
  }
  return attach(enabled, visible);
}

function QuotaBars({ used, resetAt, theme, oldQuota, visible }: Pick<PluginSidebarItemProps, "theme"> & {
  used: number;
  resetAt: number;
  oldQuota: boolean;
  visible: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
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
  const elapsed = quotaTimePercent(resetAt, now);
  if (now >= resetAt * 1000) return null;
  return (
    <View style={{ gap: metricRows }}>
      {[
        { id: "insights-quota-bar", progress: used, color: colors[quotaTone(used, !oldQuota)], time: false },
        { id: "insights-quota-time-bar", progress: elapsed, color: colors.accent, time: true },
      ].map(({ id, progress, color, time }) => (
        <View key={id} testID={id} aria-hidden={!time} accessibilityElementsHidden={!time}
          importantForAccessibility={time ? "auto" : "no-hide-descendants"}
          accessible={time} accessibilityRole={time ? "progressbar" : undefined}
          accessibilityLabel={time ? "七日时间进度" : undefined}
          accessibilityValue={time ? { min: 0, max: 100, now: Math.floor(elapsed) } : undefined}
          style={{ flexDirection: "row", gap: 2 }}>
          {quotaSegments(progress).map((fill, index) => <View key={index}
            style={{ flex: 1, height: 4, borderRadius: 2, overflow: "hidden" }}>
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.foregroundMuted, opacity: 0.2 }]} />
            {fill > 0 && <View style={{ height: 4, width: `${fill}%`, borderRadius: 2, backgroundColor: color }} />}
          </View>)}
        </View>
      ))}
    </View>
  );
}

export function AccountMetrics({ reading, theme, narrow, reserveLayout = false, headerAccessory, offline = false, visible = true }: Pick<PluginSidebarItemProps, "theme"> & {
  reading: AccountSnapshot | undefined;
  narrow: boolean;
  reserveLayout?: boolean;
  headerAccessory?: ReactNode;
  offline?: boolean;
  visible?: boolean;
}) {
  const snapshot = reading?.state === "enabled" ? reading : undefined;
  const state = reading?.state;
  const showDetails = !!snapshot || reserveLayout || state === "error" || state === "available" || state === undefined;
  const window = snapshot?.quota.data?.window;
  const cards = snapshot?.quota.data?.cards;
  const percent = window ? quotaPercent(window.used) : "";
  const periods = ["今日使用", "七日使用", "月度使用"] as const;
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
      <View key={label} accessible accessibilityLabel={[label, ...(header ? periods : description)].join("，")}>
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
    ["合计消耗", data.map(v => v ? formatMetric("input", { state: "ready", value: v.tokens }, true) : "")],
    ["请求计数", data.map(v => v ? v.requests.toLocaleString("en-US") : "")],
    ["缓存命中", data.map(v => v?.cache == null ? "" : formatMetric("cache", { state: "ready", value: v.cache }))],
  ] as const;
  const oldQuota = offline || snapshot?.quota.state === "stale";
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
        {window && <QuotaBars key={window.resetAt} theme={theme} used={window.used} resetAt={window.resetAt}
          oldQuota={oldQuota} visible={visible} />}
      </View>
      {showDetails && <>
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
        <MetricDivider theme={theme} />
        {narrow ? <>
          <MetricText theme={theme} accessibilityRole="header">账户指标</MetricText>
          {rows.map(([label, values]) => <View key={label} style={{ gap: metricRows }}>
            <MetricText theme={theme} accessibilityRole="header">{label}</MetricText>
            {periods.map((period, index) => <MetricRow key={period}>
              <MetricPair theme={theme} label={period} value={values[index]}
                description={`${period}，${describeUsage(values[index], index)}`} />
            </MetricRow>)}
          </View>)}
        </> : <View style={{ gap: metricRows }}>
          {row("账户指标", periods, true)}
          {rows.map(([label, values]) => row(label, values))}
        </View>}
      </>}
    </View>
  );
}
