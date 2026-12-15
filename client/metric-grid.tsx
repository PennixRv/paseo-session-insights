import { Children, useState, type ReactNode } from "react";
import { Text, View, useWindowDimensions, type LayoutChangeEvent, type TextProps } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";

type Theme = PluginHostProps["theme"];
export const metricInset = 8;
export const metricColumns = 8;
const metricCenter = 28;
export const metricRows = 4;
export const metricSection = 8;
export const metricSheetBottom = 16;

export function useMetricGrid(theme: Theme) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const usefulWidth = width / Math.max(1, metricFontSize(theme) * fontScale / 15);
  return { narrow: width > 0 && usefulWidth < 320, onLayout: (event: LayoutChangeEvent) => {
    setWidth(event.nativeEvent.layout.width);
  } };
}

export function metricFontSize(theme: Theme) {
  return theme.fontSize?.base ?? 14;
}

export function isLightSurface(color: string) {
  const hex = color.slice(1);
  const rgb = hex.length === 3 ? hex.replace(/./g, digit => digit + digit) : hex.slice(0, 6);
  const [red, green, blue] = [0, 2, 4].map(start => Number.parseInt(rgb.slice(start, start + 2), 16));
  // The plugin theme exposes surface colors, but not its light/dark mode.
  return red * 0.299 + green * 0.587 + blue * 0.114 >= 128;
}

function metricHeadingColor({ colors }: Theme) {
  return isLightSurface(colors.surface0) ? "#000000" : colors.foreground;
}

export function MetricRow({ children }: { children: ReactNode }) {
  const cells = Children.toArray(children);
  // A two-column span includes one inner gap. Both row shapes share the same center gutter.
  const gap = cells.length === 2 ? metricCenter : metricColumns;
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap }}>
    {cells.length === 4 ? [cells[0], cells[1], <View key="center-gutter" style={{ width: metricCenter - 2 * metricColumns }} />, cells[2], cells[3]] : cells}
  </View>;
}

export function MetricText({ theme, children, numeric = false, heading = false, small = false,
  single = false, cell = false, ...props }: {
  theme: Theme; children: ReactNode; numeric?: boolean; heading?: boolean; small?: boolean;
  single?: boolean; cell?: boolean;
} & Pick<TextProps, "testID" | "accessibilityRole" | "accessibilityLabel" | "accessibilityLiveRegion">) {
  const fontSize = small ? theme.fontSize?.sm ?? 12 : metricFontSize(theme);
  return <Text {...props} numberOfLines={single ? 1 : undefined}
    style={{
      fontSize, lineHeight: Math.ceil(fontSize * 19 / 14),
      color: heading ? metricHeadingColor(theme) : small ? theme.colors.foregroundMuted : theme.colors.foreground,
      opacity: heading || small ? 1 : 0.85,
      fontWeight: "400",
      ...(numeric ? { textAlign: "right", fontVariant: ["tabular-nums"] } : {}),
      ...(cell ? { flex: 1, minWidth: 0 } : {}),
    }}>{children}</Text>;
}

export function MetricPair({ theme, label, value, description = `${label}，${value}`, testID }: {
  theme: Theme; label: string; value: string; description?: string; testID?: string;
}) {
  return <View testID={testID} accessible accessibilityLabel={description}
    style={{ flex: 1, minWidth: 0, flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: metricRows }}>
    <View style={{ flexShrink: 1, minWidth: 0 }}><MetricText theme={theme}>{label}</MetricText></View>
    <MetricText theme={theme} numeric>{value}</MetricText>
  </View>;
}

export function MetricDivider({ theme, testID }: { theme: Theme; testID?: string }) {
  return <View testID={testID} style={{ height: 1, backgroundColor: theme.colors.border }} />;
}
