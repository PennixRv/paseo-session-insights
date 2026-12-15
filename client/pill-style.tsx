import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, AppState, Platform, Text, View, type TextStyle } from "react-native";

type Theme = PluginHostProps["theme"];
export const pillIconSize = 16;
export function pillBody({ colors }: Theme, reserved: boolean) {
  return {
    minHeight: 28, paddingHorizontal: reserved ? 4 : 7, paddingVertical: 2, borderRadius: 14, flexShrink: 0,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
    flexDirection: "row", alignItems: "center", justifyContent: "center",
  } as const;
}

export function pillLabelStyle(theme: Theme): TextStyle {
  return { fontSize: (theme.fontSize?.sm ?? 12) + 1, color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"] };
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

export function RunningRing({ color, size = pillIconSize, singleArc = false }: { color: string; size?: number; singleArc?: boolean }) {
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
  const arc = singleArc ? <Icon name="LoaderCircle" size={pillIconSize} color={color} /> :
    <View style={{ ...ring, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />;
  const frame = singleArc ? { position: "absolute", width: pillIconSize, height: pillIconSize } as const : position;
  return <View testID="insights-running-ring" style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
    {!singleArc && <View style={{ ...ring, borderColor: color, opacity: 0.3 }} />}
    {rotation ? <Animated.View style={[frame, moving && { transform: [{ rotate: rotation }] }]}>{arc}</Animated.View>
      : <View ref={ref} style={frame}>{arc}</View>}
    {!singleArc && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />}
  </View>;
}
