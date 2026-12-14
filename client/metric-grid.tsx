import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";

type Theme = PluginHostProps["theme"];
export const metricGutter = 16;
export const metricInset = 8;

export function MetricRow({ children, gap = metricGutter }: { children: ReactNode; gap?: number }) {
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap }}>{children}</View>;
}

export function MetricText({ theme, children, numeric = false, heading = false, single = false, cell = false }: {
  theme: Theme; children: ReactNode; numeric?: boolean; heading?: boolean; single?: boolean; cell?: boolean;
}) {
  return <Text numberOfLines={single ? 1 : undefined}
    style={{
      color: numeric || heading ? theme.colors.foreground : theme.colors.foregroundMuted,
      fontSize: 14, fontWeight: heading ? "500" : "400",
      ...(numeric ? { textAlign: "right", fontVariant: ["tabular-nums"] } : {}),
      ...(cell ? { flex: 1, minWidth: 0 } : {}),
    }}>{children}</Text>;
}

export function MetricPair({ theme, label, value, description = `${label}，${value}`, testID, stacked = false }: {
  theme: Theme; label: string; value: string; description?: string; testID?: string; stacked?: boolean;
}) {
  return <View testID={testID} accessible accessibilityLabel={description}
    style={{ flex: 1, minWidth: 0, flexDirection: stacked ? "column" : "row",
      justifyContent: "space-between", alignItems: stacked ? "stretch" : "baseline", gap: stacked ? 2 : 4 }}>
    <MetricText theme={theme} single>{label}</MetricText>
    <View style={stacked ? undefined : { flexShrink: 1, minWidth: 0 }}>
      <MetricText theme={theme} numeric>{value}</MetricText>
    </View>
  </View>;
}
