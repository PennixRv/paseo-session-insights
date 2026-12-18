import type { PluginHostProps } from "@getpaseo/plugin/client";
import { StyleSheet, View } from "react-native";
import type { CopilotReading } from "../shared/copilot.ts";
import { formatAccountTime, formatMetric } from "../shared/format.ts";
import type { CopilotView } from "./copilot-state.ts";
import { MetricDivider, MetricPair, MetricRow, MetricText, metricRows, metricSection } from "./metric-grid.tsx";
import { useMetricReading } from "./metric-reading.ts";
import { quotaPercent, quotaTone } from "./quota-display.ts";

export function useCopilot(view: CopilotView, online: boolean) {
  const reading = useMetricReading(view, true, online);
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
    value == null ? "" : formatMetric(id, { state: "ready", value }, id !== "cache");
  const describe = (label: string, value: string, stale: boolean) =>
    `${label}，${value || "暂无数据"}${stale && value ? "，上次读数" : ""}`;
  const pair = (label: string, value: string, stale: boolean) =>
    <MetricPair theme={theme} label={label} value={value} description={describe(label, value, stale)} />;
  const usedPercent = percent === undefined ? "" : quotaPercent(percent);
  return <View testID="insights-copilot" style={{ gap: metricSection }}>
    <View style={{ gap: metricRows, opacity: quotaStale ? 0.65 : 1 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: metricRows }}>
        <MetricText theme={theme} heading cell accessibilityRole="header">GitHub Copilot</MetricText>
        <MetricText theme={theme} numeric testID="insights-copilot-ratio"
          accessibilityLabel={ratio ? describe("已用额度与总额度", ratio, quotaStale) : undefined}>{ratio}</MetricText>
      </View>
      <View testID="insights-copilot-quota-bar" accessible accessibilityRole="progressbar"
        accessibilityLabel={describe("额度使用", usedPercent, quotaStale)}
        accessibilityValue={percent === undefined ? undefined : { min: 0, max: 100, now: Math.min(100, percent) }}
        style={{ height: 4, borderRadius: 2, overflow: "hidden" }}>
        <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.foregroundMuted, opacity: 0.2 }]} />
        {percent !== undefined && <View style={{ height: 4, width: `${Math.min(100, percent)}%`, borderRadius: 2,
          backgroundColor: theme.colors[quotaTone(percent, !quotaStale)] }} />}
      </View>
    </View>
    <View style={{ opacity: quotaStale ? 0.65 : 1 }}>
      <MetricRow compact={narrow}>
        {pair("额度重置", quota?.resetAt === undefined ? "" : formatAccountTime(quota.resetAt / 1000), quotaStale)}
        {pair("额度使用", usedPercent, quotaStale)}
      </MetricRow>
    </View>
    <MetricDivider theme={theme} within testID="insights-copilot-section-divider" />
    <View testID="insights-copilot-cycle" style={{ gap: metricRows, opacity: usageStale ? 0.65 : 1 }}>
      <MetricRow compact={narrow}>
        {pair("输入消耗", numeric("input", usage?.input), usageStale)}
        {pair("输出消耗", numeric("output", usage?.output), usageStale)}
      </MetricRow>
      <MetricRow compact={narrow}>
        {pair("请求计数", usage?.requests.toLocaleString("en-US") ?? "", usageStale)}
        {pair("缓存命中", numeric("cache", usage?.cache), usageStale)}
      </MetricRow>
    </View>
  </View>;
}
