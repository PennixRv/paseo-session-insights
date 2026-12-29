import type { PluginComposerPillItemProps, PluginPopoverProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, findNodeHandle, Modal, Platform, Pressable, Text, useWindowDimensions, View } from "react-native";
import { pillBody, pillIconSlot, pillLabelStyle } from "./pill-style.tsx";
import { placePillPanel } from "./pill-placement.ts";
import { ClippedText } from "./metric-grid.tsx";

type Props = PluginComposerPillItemProps;
type Anchor = { x: number; y: number; width: number; height: number };
type Content = (frame: Omit<PluginPopoverProps, "close"> & { close(restoreFocus?: boolean): void }) => ReactNode;
type Part = { icon?: ReactNode; text?: string; gap?: number; color?: string };
const row = { flexDirection: "row", flexShrink: 0, alignItems: "center", justifyContent: "center" } as const;

export function Capsule({ item, label, testID, parts, content, restore, onPress, hidden, panelWidth, panelTitle }: {
  item: Props; label: string; testID: string; parts: readonly Part[]; content?: Content;
  restore?: (open: () => void) => ReactNode;
  onPress?: () => void;
  hidden?: boolean;
  panelWidth?: number;
  panelTitle?: string;
}) {
  const button = useRef<View>(null);
  const opened = useRef(false);
  const [anchor, setAnchor] = useState<Anchor>();
  const [hovered, setHovered] = useState(false);
  const { width, height } = useWindowDimensions();
  function close(restoreFocus = true) {
    opened.current = false;
    setAnchor(undefined);
    setHovered(false);
    if (restoreFocus) requestAnimationFrame(() => focusControl(button.current));
  }
  useEffect(() => () => { opened.current = false; }, []);
  useEffect(() => {
    if (!hidden) return;
    opened.current = false;
    setAnchor(undefined);
    setHovered(false);
  }, [hidden]);
  useEffect(() => {
    if (!anchor || Platform.OS !== "web") return;
    const node = button.current as unknown as HTMLElement | null;
    if (!node) return;
    let frame: number;
    const update = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      setAnchor(current => current && (current.x !== x || current.y !== y ||
        current.width !== width || current.height !== height) ? { x, y, width, height } : current);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(schedule);
    const parent = node.parentElement;
    const children = () => {
      if (parent) Array.from(parent.children).forEach(child => observer.observe(child));
      schedule();
    };
    const changes = new MutationObserver(children);
    if (parent) changes.observe(parent, { childList: true });
    children();
    for (let current: HTMLElement | null = node; current; current = current.parentElement) observer.observe(current);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      changes.disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [!!anchor, width, height]);

  function open() {
    if (!content) return;
    if (item.layout.compact) {
      item.openPopover(frame => <>{content(frame)}</>);
      return;
    }
    if (opened.current) return;
    opened.current = true;
    const target = button.current;
    if (!target) { opened.current = false; return; }
    target.measureInWindow((x, y, w, h) => {
      if (!opened.current) return;
      if (w > 0 && h > 0) setAnchor({ x, y, width: w, height: h });
      else opened.current = false;
    });
  }

  const textStyle = pillLabelStyle(item.theme);
  const body = <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
    testID={`${testID}-contents`} style={[row, { gap: 4 }]}>
    {parts.map(({ icon, text, gap = 0, color }, index) => <View key={index} style={[row, { gap }]}>
      {icon && <View style={{ width: pillIconSlot, height: pillIconSlot, alignItems: "center", justifyContent: "center" }}>
        {icon}
      </View>}
      {!!text && <ClippedText style={[textStyle, color ? { color } : undefined]}>{text}</ClippedText>}
    </View>)}
  </View>;
  const chrome = pillBody(item.theme);
  if (!content) return <View testID={testID} accessible accessibilityLabel={label} style={chrome}>{body}</View>;
  return <>
    {restore?.(open)}
    {!hidden && <Pressable ref={button} collapsable={false} testID={testID} accessibilityRole="button"
      hitSlop={item.layout.compact ? { top: 2, bottom: 2 } : undefined}
      accessibilityLabel={label} accessibilityState={item.layout.compact ? undefined : { expanded: !!anchor }}
      onPress={() => { onPress?.(); open(); }} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [chrome,
        (hovered || pressed || anchor) && { backgroundColor: item.theme.colors.surface2 }]}>
      {body}
    </Pressable>}
    {!hidden && anchor && <AnchoredSurface anchor={anchor} theme={item.theme} onClose={close} testID={`${testID}-popover`}
      panelWidth={panelWidth} panelTitle={panelTitle}>
      {content({ ...item, close })}
    </AnchoredSurface>}
  </>;
}

function focusControl(control: View | null) {
  if (!control) return;
  control.focus();
  const node = findNodeHandle(control);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}

function AnchoredSurface({ anchor, theme, onClose, testID, children, panelWidth, panelTitle }: {
  anchor: Anchor; theme: Props["theme"]; onClose(): void; testID: string; children: ReactNode; panelWidth?: number; panelTitle?: string;
}) {
  const opacity = useRef(new Animated.Value(1)).current;
  const surface = useRef<View>(null);
  const mountPanel = useCallback((control: View | null) => {
    if (control) requestAnimationFrame(() => focusControl(control));
  }, []);
  const [frame, setFrame] = useState<Anchor>();
  const placement = frame && placePillPanel({ ...anchor, x: anchor.x - frame.x, y: anchor.y - frame.y }, frame.width, frame.height, panelWidth);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [onClose]);
  useEffect(() => {
    let mounted = true;
    const fade = Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true, isInteraction: false });
    void AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (mounted && !reduced) { opacity.setValue(0); fade.start(); }
    }).catch(() => {});
    return () => { mounted = false; fade.stop(); };
  }, [opacity]);
  return <Modal transparent visible animationType="none" onRequestClose={onClose}>
    <View ref={surface} collapsable={false} style={{ flex: 1 }} onLayout={() => {
      surface.current?.measureInWindow((x, y, width, height) => {
        if (width > 0 && height > 0) setFrame({ x, y, width, height });
      });
    }}>
      <Pressable onPress={onClose} testID={`${testID}-dismiss`} accessible={false} importantForAccessibility="no"
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
      {placement && <Animated.View ref={mountPanel} testID={testID} accessibilityViewIsModal tabIndex={-1}
        style={{ position: "absolute", ...placement, opacity,
          backgroundColor: theme.colors.surface1, borderColor: theme.colors.border,
          borderWidth: 1, borderRadius: 14, shadowColor: "#000", shadowOpacity: .18, shadowRadius: 14,
          shadowOffset: { width: 0, height: 5 }, elevation: 5 }}>
        <View style={{ flexShrink: 1, minHeight: 0, borderRadius: 13, overflow: "hidden" }}>
          {!!panelTitle && <View style={{ flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 12, paddingRight: 4 }}>
            <ClippedText accessibilityRole="header" style={{ flex: 1, minWidth: 0,
              fontSize: theme.fontSize?.base ?? 14, fontWeight: "600", color: theme.colors.foreground }}>{panelTitle}</ClippedText>
            <Pressable onPress={onClose} testID={`${testID}-close`} accessibilityRole="button" accessibilityLabel="关闭面板"
              style={({ pressed }) => ({ width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 6,
                backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
              <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
            </Pressable>
          </View>}
          {children}
        </View>
      </Animated.View>}
    </View>
  </Modal>;
}
