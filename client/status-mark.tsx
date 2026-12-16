import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, Platform, View } from "react-native";
import type { CollaborationMark } from "./collaboration-presentation.ts";
import { isLightSurface } from "./metric-grid.tsx";
import { pillIconSize, usePillMotion } from "./pill-style.tsx";
import { innerPaths, loadingArc, queuedRing, statusRing, svg } from "./status-glyphs.ts";

type Colors = PluginHostProps["theme"]["colors"];
const overlay = { position: "absolute", top: 0, left: 0 } as const;
const dot = '<circle cx="12" cy="12" r="3.5"/>';
const markColors = { blocked: "statusWarning", review: "statusSuccess", failed: "statusDanger" } as const;

export function statusColor(mark: CollaborationMark, colors: Colors, fresh = true) {
  if (!fresh) return colors.foregroundMuted;
  if (mark === "running") return isLightSurface(colors.surface1) ? "#1d6eb3" : "#78baff";
  if (mark === "blocked" || mark === "review" || mark === "failed") return colors[markColors[mark]];
  return colors.foregroundMuted;
}

export function StatusMark({ mark, colors, fresh = true, active = true }: {
  mark: CollaborationMark; colors: Colors; fresh?: boolean; active?: boolean;
}) {
  const motion = usePillMotion(active && fresh && mark !== "idle" && mark !== "done");
  const color = statusColor(mark, colors, fresh);
  const glyph = (body: string) => <Icon icon={svg(body)} size={pillIconSize} color={color} />;
  let icon: ReactNode;
  switch (mark) {
    case "running":
      icon = <>
        {glyph(`${motion ? `<g opacity=".28">${statusRing}</g>` : statusRing}${dot}`)}
        {motion && <MarkMotion kind="rotate">{glyph(loadingArc)}</MarkMotion>}
      </>;
      break;
    case "pending":
      icon = <>{glyph(dot)}<MarkMotion kind="rotate" enabled={motion} slow>{glyph(queuedRing)}</MarkMotion></>;
      break;
    case "preparing":
    case "reconciling":
    case "idle":
      icon = <>
        {glyph(statusRing)}
        {[7.5, 12, 16.5].map((x, index) => <MarkMotion key={x} kind="relay" enabled={motion} delay={index * 160}>
          {glyph(`<circle cx="${x}" cy="12" r="1.5"/>`)}
        </MarkMotion>)}
      </>;
      break;
    default:
      icon = <>
        {glyph(statusRing)}
        <MarkMotion kind="signal" enabled={motion}>{glyph(`<path d="${innerPaths[mark]}"/>`)}</MarkMotion>
      </>;
  }
  return <View testID={`collaboration-mark-${mark}`} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ width: pillIconSize, height: pillIconSize, flexShrink: 0 }}>{icon}</View>;
}

type MotionProps = {
  kind: "rotate" | "signal" | "relay"; enabled?: boolean; slow?: boolean; delay?: number; children: ReactNode;
};

function MarkMotion(props: MotionProps) {
  return Platform.OS === "web" ? <WebMarkMotion {...props} /> : <NativeMarkMotion {...props} />;
}

function WebMarkMotion({ kind, enabled = true, slow = false, delay = 0, children }: MotionProps) {
  const node = useRef<View>(null);
  useEffect(() => {
    if (!enabled) return;
    // React Native Web's native-driver loop stops after its first timing pass.
    const element = node.current as unknown as HTMLElement;
    const frames = kind === "rotate" ? [{ transform: "rotate(0deg)" }, { transform: `rotate(${slow ? 60 : 360}deg)` }]
      : kind === "signal" ? [{ opacity: 1, easing: "steps(1, end)" },
        { opacity: 0, offset: .68, easing: "steps(1, end)" }, { opacity: 1 }]
      : [{ opacity: .38 }, { opacity: 1, offset: .25 }, { opacity: 1, offset: .49 },
        { opacity: .38, offset: .72 }, { opacity: .38 }];
    const animation = element.animate(frames, {
      duration: kind === "relay" ? 1650 : kind === "signal" || slow ? 1800 : 900,
      iterations: Infinity, delay,
      easing: kind === "rotate" && !slow ? "steps(27)" : "linear",
    });
    return () => animation.cancel();
  }, [kind, enabled, slow, delay]);
  return <View ref={node} testID={`collaboration-${kind}`} style={overlay}>{children}</View>;
}

function NativeMarkMotion({ kind, enabled = true, slow = false, delay = 0, children }: MotionProps) {
  const phase = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!enabled) return;
    const duration = kind === "relay" ? 1650 : kind === "signal" || slow ? 1800 : 900;
    const easing = kind === "signal" ? (value: number) => value >= .68 && value < 1 ? 1 : 0
      : kind === "rotate" && !slow ? (value: number) => Math.floor(value * 27) / 27 : Easing.linear;
    const timing = Animated.timing(phase, {
      toValue: 1, duration, easing,
      useNativeDriver: true, isInteraction: false,
    });
    phase.setValue(0);
    const loop = Animated.loop(timing);
    const start = delay ? setTimeout(() => loop.start(), delay) : undefined;
    if (!delay) loop.start();
    return () => { if (start) clearTimeout(start); loop.stop(); };
  }, [phase, kind, enabled, slow, delay]);
  const motionStyle = kind === "rotate"
    ? { transform: [{ rotate: phase.interpolate({ inputRange: [0, 1], outputRange: ["0deg", slow ? "60deg" : "360deg"] }) }] }
    : { opacity: kind === "relay"
      ? phase.interpolate({ inputRange: [0, .25, .49, .72, 1], outputRange: [.38, 1, 1, .38, .38] })
      : phase.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) };
  return <Animated.View testID={`collaboration-${kind}`} style={[overlay, enabled && motionStyle]}>{children}</Animated.View>;
}
