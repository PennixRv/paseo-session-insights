import { useRpc, type PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { copilotRpc, currentCopilotReading, type CopilotReading } from "../shared/copilot.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricRows } from "./metric-grid.tsx";
import { quotaPercent, quotaTone } from "./quota-display.ts";

export function useCopilot(hostId: string, online: boolean) {
  const read = useRpc(copilotRpc);
  const [snapshot, setSnapshot] = useState<{ hostId: string; reading: CopilotReading }>();
  useEffect(() => {
    if (!online) return;
    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      if (pending || (AppState.currentState && AppState.currentState !== "active")) return;
      pending = true;
      void read({}).then(reading => {
        if (active) setSnapshot({ hostId, reading });
      }, () => {
        if (active) setSnapshot(previous => previous?.hostId === hostId && previous.reading.state === "enabled"
          ? { hostId, reading: { ...previous.reading, quotaStale: true, usageStale: true } } : previous);
      }).finally(() => {
        pending = false;
        if (active) timer = setTimeout(tick, 60_000);
      });
    };
    const app = AppState.addEventListener("change", state => {
      if (state === "active") tick();
      else clearTimeout(timer);
    });
    tick();
    return () => { active = false; clearTimeout(timer); app.remove(); };
  }, [hostId, online, read]);
  const reading = snapshot?.hostId === hostId ? currentCopilotReading(snapshot.reading, Date.now()) : undefined;
  const resetAt = reading?.state === "enabled" ? reading.quota?.resetAt : undefined;
  useEffect(() => {
    if (resetAt === undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    const expire = () => {
      const remaining = resetAt - Date.now();
      if (remaining > 0) {
        timer = setTimeout(expire, Math.min(2_147_483_647, remaining));
      } else {
        setSnapshot(previous => previous?.hostId === hostId
          ? { hostId, reading: currentCopilotReading(previous.reading, Date.now()) } : previous);
      }
    };
    expire();
    return () => clearTimeout(timer);
  }, [hostId, resetAt]);
  return reading?.state === "enabled" ? reading : undefined;
}

const formatQuota = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 21 });

export function CopilotMetrics({ theme, reading, offline, narrow }: Pick<PluginHostProps, "theme"> & {
  reading: Extract<CopilotReading, { state: "enabled" }>; offline: boolean; narrow: boolean;
}) {
  const { quota, usage } = reading;
  const quotaStale = Boolean(quota && (offline || reading.quotaStale));
  const usageStale = Boolean(usage && (offline || reading.usageStale));
  const percent = quota?.percent;
  const ratio = quota?.used !== undefined && quota.limit !== undefined
    ? `${formatQuota.format(quota.used)} / ${formatQuota.format(quota.limit)}` : quota?.unlimited ? "不限量" : "";
  const numeric = (id: "input" | "output" | "cache", value: number | null | undefined) =>
    value == null ? "—" : formatMetric(id, { state: "ready", value });
  const describe = (label: string, value: string, stale: boolean) =>
    `${label}，${value === "—" ? "暂无数据" : value}${stale && value !== "—" ? "，上次读数" : ""}`;
  const pair = (label: string, value: string, stale: boolean) =>
    <MetricPair theme={theme} label={label} value={value} description={describe(label, value, stale)} />;
  return <View testID="insights-copilot" style={{ gap: metricRows }}>
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: metricRows }}>
      <MetricText theme={theme} heading cell accessibilityRole="header">GitHub Copilot</MetricText>
      <MetricText theme={theme} numeric testID="insights-copilot-ratio"
        accessibilityLabel={ratio ? describe("已用额度与总额度", ratio, quotaStale) : undefined}>{ratio}</MetricText>
    </View>
    <View testID="insights-copilot-quota-bar" accessible accessibilityRole="progressbar"
      accessibilityLabel={describe("额度使用", percent === undefined ? "—" : quotaPercent(percent), quotaStale)}
      accessibilityValue={percent === undefined ? undefined : { min: 0, max: 100, now: Math.min(100, percent) }}
      style={{ height: 4, borderRadius: 2, overflow: "hidden" }}>
      <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.foregroundMuted, opacity: 0.2 }]} />
      {percent !== undefined && <View style={{ height: 4, width: `${Math.min(100, percent)}%`, borderRadius: 2,
        backgroundColor: theme.colors[quotaTone(percent, !quotaStale)] }} />}
    </View>
    <MetricRow compact={narrow}>
      {pair("额度重置", quota?.resetAt === undefined ? "—" : formatAccountTime(quota.resetAt / 1000), quotaStale)}
      {pair("额度使用", percent === undefined ? "—" : quotaPercent(percent), quotaStale)}
    </MetricRow>
    <MetricDivider theme={theme} within testID="insights-copilot-section-divider" />
    <MetricRow compact={narrow}>
      {pair("输入消耗", numeric("input", usage?.input), usageStale)}
      {pair("输出消耗", numeric("output", usage?.output), usageStale)}
    </MetricRow>
    <MetricRow compact={narrow}>
      {pair("请求计数", usage?.requests.toLocaleString("en-US") ?? "—", usageStale)}
      {pair("缓存命中", numeric("cache", usage?.cache), usageStale)}
    </MetricRow>
    {(quotaStale || usageStale) && <MetricText theme={theme} testID="insights-copilot-stale">上次读数</MetricText>}
  </View>;
}
