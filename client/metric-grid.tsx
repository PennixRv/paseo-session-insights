import type { ReactNode } from "react";
import { Text, View, type TextProps } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";

type Theme = PluginHostProps["theme"];
export const metricInset = 8;
export const metricColumns = 24;
export const metricRows = 4;
export const metricSection = 8;
export const metricBottom = 10;
export const metricText = { fontSize: 14, lineHeight: 19, fontWeight: "400" } as const;

export function MetricRow({ children, gap = metricColumns }: { children: ReactNode; gap?: number }) {
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap }}>{children}</View>;
}

export function MetricText({ theme, children, numeric = false, heading = false, single = false, cell = false, ...props }: {
  theme: Theme; children: ReactNode; numeric?: boolean; heading?: boolean; single?: boolean; cell?: boolean;
} & Pick<TextProps, "testID" | "accessibilityRole" | "accessibilityLabel">) {
  return <Text {...props} numberOfLines={single ? 1 : undefined}
    style={{
      ...metricText,
      color: numeric || heading ? theme.colors.foreground : theme.colors.foregroundMuted,
      fontWeight: heading ? "500" : "400",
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

export function MetricDivider({ theme }: { theme: Theme }) {
  return <View style={{ height: 1, backgroundColor: theme.colors.border }} />;
}
