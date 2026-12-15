import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Platform, Text, View, type TextStyle } from "react-native";

type Theme = PluginHostProps["theme"];
export const pillIconSize = 16;
export const pillInset = 4;
const pillBorder = 1;
export const pillInlineChrome = 2 * (pillInset + pillBorder);

export function pillBody({ colors }: Theme) {
  return {
    minHeight: 32, paddingHorizontal: pillInset, paddingVertical: 3, borderRadius: 15, flexShrink: 0,
    borderWidth: pillBorder, borderColor: colors.border, backgroundColor: colors.surface1,
    flexDirection: "row", alignItems: "center",
  } as const;
}

export function pillLabelStyle(theme: Theme): TextStyle {
  return { fontSize: (theme.fontSize?.sm ?? 12) + 1, color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"] };
}

export function PillValue({ theme, value, reserve, align = "left", testID }: {
  theme: Theme; value: string; reserve: readonly string[]; align?: "left" | "right"; testID?: string;
}) {
  const text = pillLabelStyle(theme);
  // Measure real font and units, including accessibility scaling, without measuring live values.
  return <View testID={testID}>
    {reserve.map((sample, i) => <Text key={sample} numberOfLines={1}
      style={[text, { alignSelf: "flex-start", opacity: 0 }, i > 0 && { height: 0 }]}>{sample}</Text>)}
    <Text numberOfLines={1} style={[text, { position: "absolute", left: 0, right: 0, textAlign: align }]}>{value}</Text>
  </View>;
}

export function PillReadings({ theme, ttft, tps, prompt = false }: {
  theme: Theme; ttft?: string; tps?: string; prompt?: boolean;
}) {
  const showPrompt = prompt && ttft === undefined && tps === undefined;
  const text = pillLabelStyle(theme);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
    <PillValue theme={theme} testID="pill-ttft" value={showPrompt ? "" : ttft ?? "—"} reserve={["999ms", "99.9s", "≥1ks"]} align="right" />
    <Text testID="pill-divider" style={[text, showPrompt && { opacity: 0 }]}>|</Text>
    <PillValue theme={theme} testID="pill-tps" value={showPrompt ? "" : tps ?? "—"} reserve={["99.9tps", "<.01tps", "≥1ktps"]} />
    {showPrompt && <Text style={[text, { position: "absolute", left: 0 }]}>指标</Text>}
  </View>;
}

// Match Paseo v0.21.3's StatusRing geometry and cadence. Its clock is not exported to plugins.
const period = 900;
const steps = 27;
const ringSize = 12;
const ring = { position: "absolute", width: ringSize, height: ringSize, borderRadius: ringSize / 2, borderWidth: 1.5 } as const;
const nativePhase = Platform.OS === "web" ? null : new Animated.Value(0);
const rotation = nativePhase?.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
let ringUsers = 0;
let nativeLoop: Animated.CompositeAnimation | undefined;
type RingElement = {
  animate(frames: { transform: string; easing?: string }[], options: { duration: number; iterations: number }):
    { startTime: number; cancel(): void };
};

export function RunningRing({ color, size = pillIconSize }: { color: string; size?: number }) {
  const ref = useRef<View>(null);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    let mounted = true;
    let reduced = true;
    let visible = AppState.currentState == null || AppState.currentState === "active";
    const update = () => { if (mounted) setMoving(!reduced && visible); };
    const reduce = (value: boolean) => { reduced = value; update(); };
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", reduce);
    const focus = AppState.addEventListener("change", state => { visible = state === "active"; update(); });
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce).catch(() => {});
    return () => { mounted = false; motion.remove(); focus.remove(); };
  }, []);
  useEffect(() => {
    if (!moving) return;
    if (!nativePhase) {
      const element = ref.current as unknown as RingElement | null;
      const animation = element?.animate?.([
        { transform: "rotate(0deg)", easing: `steps(${steps})` },
        { transform: "rotate(360deg)" },
      ], { duration: period, iterations: Infinity });
      if (animation) animation.startTime = 0.0025;
      return () => animation?.cancel();
    }
    if (ringUsers++ === 0) {
      nativePhase.setValue(0);
      nativeLoop = Animated.loop(Animated.timing(nativePhase, {
        toValue: 1, duration: period, easing: value => Math.floor(value * steps) / steps,
        useNativeDriver: true, isInteraction: false,
      }));
      nativeLoop.start();
    }
    return () => { if (--ringUsers === 0) nativeLoop?.stop(); };
  }, [moving]);

  const position = { position: "absolute", width: ringSize, height: ringSize } as const;
  const arc = <View style={{ ...ring, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />;
  return <View testID="insights-running-ring" style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
    <View style={{ ...ring, borderColor: color, opacity: 0.3 }} />
    {rotation ? <Animated.View style={[position, moving && { transform: [{ rotate: rotation }] }]}>{arc}</Animated.View>
      : <View ref={ref} style={position}>{arc}</View>}
    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
  </View>;
}
