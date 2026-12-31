import { Children, useState, type ReactNode } from "react";
import { Platform, Text, View, useWindowDimensions, type LayoutChangeEvent, type TextProps, type TextStyle } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";

type Theme = PluginHostProps["theme"];
export const metricInset = 8;
const metricColumns = 8;
const metricCenter = 28;
export const metricRows = 4;
export const metricSection = 8;
export const metricSheetBottom = 8;

const clipWidth = { maxWidth: "100%" } as const;
const webClip = { ...clipWidth, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "clip" } as TextStyle;

export function ClippedText({ style, ...props }: TextProps) {
  if (Platform.OS === "web") return <Text {...props} style={[style, webClip]} />;
  return <Text {...props} style={[style, clipWidth]} numberOfLines={1} ellipsizeMode="clip" />;
}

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

export function MetricRow({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const cells = Children.toArray(children);
  // A two-column span includes one inner gap. Both row shapes share the same center gutter.
  const gap = cells.length === 2 && !compact ? metricCenter : metricColumns;
  return <View style={{ flexDirection: "row", alignItems: "baseline", gap }}>
    {cells.length === 4 && !compact ? [cells[0], cells[1], <View key="center-gutter" style={{ width: metricCenter - 2 * metricColumns }} />, cells[2], cells[3]] : cells}
  </View>;
}

export function MetricText({ theme, children, numeric = false, align = numeric ? "right" : "left", heading = false,
  single = true, cell = false, fit = false, muted = false, ...props }: {
  theme: Theme; children: ReactNode; numeric?: boolean; align?: "left" | "right"; heading?: boolean;
  single?: boolean; cell?: boolean; fit?: boolean; muted?: boolean;
} & Pick<TextProps, "testID" | "accessibilityRole" | "accessibilityLabel" | "accessibilityLiveRegion">) {
  const fontSize = metricFontSize(theme);
  const Element = single ? ClippedText : Text;
  return <Element {...props}
    style={{
      fontSize, lineHeight: Math.ceil(fontSize * 19 / 14),
      color: muted ? theme.colors.foregroundMuted : heading ? metricHeadingColor(theme) : theme.colors.foreground,
      opacity: heading || muted ? 1 : 0.85,
      fontWeight: "400",
      textAlign: align,
      ...(numeric ? { fontVariant: ["tabular-nums"] } : {}),
      ...(cell ? { flex: 1, minWidth: 0 } : fit ? { flexShrink: 1, minWidth: 0 } : {}),
    }}>{children == null || children === "" ? "\u00a0" : children}</Element>;
}

export function MetricPair({ theme, label, value, description = `${label}，${value || "暂无数据"}`, testID, muted }: {
  theme: Theme; label: string; value: string; description?: string; testID?: string; muted?: boolean;
}) {
  return <View testID={testID} accessible accessibilityLabel={description}
    style={{ flex: 1, minWidth: 0, flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: metricRows }}>
    <View style={{ flexShrink: 1, minWidth: 0 }}><MetricText theme={theme}>{label}</MetricText></View>
    <MetricText theme={theme} numeric fit muted={muted}>{value}</MetricText>
  </View>;
}

export function MetricDivider({ theme, testID, within = false }: { theme: Theme; testID?: string; within?: boolean }) {
  const ink = theme.colors.foreground;
  if (!within) return <View testID={testID} style={{ height: 1, backgroundColor: ink, opacity: 0.36 }} />;
  return <View testID={testID} style={{ height: 1, overflow: "hidden", opacity: 0.25 }}>
    <View style={{ height: 4, borderWidth: 1, borderStyle: "dashed", borderColor: ink }} />
  </View>;
}
