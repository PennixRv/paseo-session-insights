import type { PluginHostProps } from "@getpaseo/plugin/client";
import { useEffect, useState } from "react";
import { AccessibilityInfo, AppState, Platform, type TextStyle } from "react-native";

type Theme = PluginHostProps["theme"];
export const pillIconSize = 20;
export const pillIconSlot = 22;

export function pillBody({ colors }: Theme) {
  return {
    minHeight: 30, paddingHorizontal: 9, paddingVertical: 3, borderRadius: 15, flexShrink: 0,
    borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
    flexDirection: "row", alignItems: "center", justifyContent: "center",
  } as const;
}

export function pillLabelStyle(theme: Theme): TextStyle {
  const fontSize = (theme.fontSize?.sm ?? 12) + 2;
  return { fontSize, lineHeight: Math.max(pillIconSlot, fontSize + 4), fontWeight: "400",
    includeFontPadding: false, color: theme.colors.foregroundMuted, fontVariant: ["tabular-nums"] };
}

export function usePillMotion(active = true) {
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (Platform.OS === "web") {
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      const sync = () => setMoving(!preference.matches && !document.hidden);
      preference.addEventListener("change", sync);
      document.addEventListener("visibilitychange", sync);
      sync();
      return () => {
        preference.removeEventListener("change", sync);
        document.removeEventListener("visibilitychange", sync);
      };
    }
    let mounted = true;
    let reduced = true;
    let foreground = AppState.currentState == null || AppState.currentState === "active";
    const update = () => {
      if (mounted) setMoving(!reduced && foreground);
    };
    const reduce = (value: boolean) => { reduced = value; update(); };
    const motion = AccessibilityInfo.addEventListener("reduceMotionChanged", reduce);
    const focus = AppState.addEventListener("change", state => { foreground = state === "active"; update(); });
    void AccessibilityInfo.isReduceMotionEnabled().then(reduce).catch(() => {});
    return () => {
      mounted = false;
      motion.remove();
      focus.remove();
    };
  }, []);
  return active && moving;
}
