import type { PluginComposerPillItemProps, PluginPopoverProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, findNodeHandle, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { pillBody, pillIconSize, pillLabelStyle } from "./pill-style.tsx";
import { placePillPanel } from "./pill-placement.ts";

type Props = PluginComposerPillItemProps;
type Anchor = { x: number; y: number; width: number; height: number };
type Content = (frame: Omit<PluginPopoverProps, "close"> & { close(restoreFocus?: boolean): void }) => ReactNode;
type Part = { icon?: ReactNode; text?: string; measureAs?: string };
const row = { flexDirection: "row", flexShrink: 0, alignItems: "center", gap: 3 } as const;

export function Capsule({ item, label, testID, parts, content, restore, onPress, anchoredOnCompact, hidden, panelWidth, panelTitle }: {
  item: Props; label: string; testID: string; parts: readonly Part[]; content?: Content;
  restore?: (open: () => void) => ReactNode;
  onPress?: () => void;
  anchoredOnCompact?: boolean;
  hidden?: boolean;
  panelWidth?: number;
  panelTitle?: string;
}) {
  const button = useRef<View>(null);
  const opened = useRef(false);
  const [anchor, setAnchor] = useState<Anchor>();
  const [active, setActive] = useState(false);
  const { width, height } = useWindowDimensions();
  function close(restoreFocus = true) {
    opened.current = false;
    setAnchor(undefined);
    if (restoreFocus) requestAnimationFrame(() => focusControl(button.current));
  }
  useEffect(() => { setAnchor(undefined); opened.current = false; }, [width, height]);
  useEffect(() => () => { opened.current = false; }, []);

  function open() {
    if (!content) return;
    if (item.layout.compact && !anchoredOnCompact) {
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
  const reserved = parts.some(part => part.measureAs !== undefined);
  const renderParts = (measuring: boolean) => parts.map(({ icon, text, measureAs }, index) =>
    <View key={index} style={row}>
      {measuring && icon ? <View style={{ width: pillIconSize, height: pillIconSize }} /> : icon}
      {text !== undefined && <Text numberOfLines={1} style={textStyle}>{measuring ? measureAs ?? text : text}</Text>}
    </View>);
  // A sample only sizes the persistent metrics shell, not the visible row or neighboring pills.
  const body = <>
    {reserved && <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      style={[row, { opacity: 0 }]}>
      {renderParts(true)}
    </View>}
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      testID={`${testID}-contents`} style={[row, reserved && StyleSheet.absoluteFill, { justifyContent: "center" }]}>
      {renderParts(false)}
    </View>
  </>;
  const chrome = pillBody(item.theme, reserved);
  if (!content) return <View testID={testID} accessible accessibilityLabel={label} style={chrome}>{body}</View>;
  return <>
    {restore?.(open)}
    {(!hidden || anchor) && <Pressable ref={button} collapsable={false} testID={testID} accessibilityRole="button"
      hitSlop={item.layout.compact ? { top: 2, bottom: 2 } : undefined}
      accessibilityLabel={label} accessibilityState={item.layout.compact && !anchoredOnCompact ? undefined : { expanded: !!anchor }}
      onPress={() => { onPress?.(); open(); }} onHoverIn={() => setActive(true)} onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      style={({ pressed }) => [chrome,
        (active || pressed || anchor) && { backgroundColor: item.theme.colors.surface2 }]}>
      {body}
    </Pressable>}
    {anchor && <AnchoredSurface anchor={anchor} theme={item.theme} onClose={close} testID={`${testID}-popover`}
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
  const closeButton = useRef<View>(null);
  const mountCloseButton = useCallback((control: View | null) => {
    closeButton.current = control;
    if (control) requestAnimationFrame(() => focusControl(closeButton.current));
  }, []);
  const [frame, setFrame] = useState<Anchor>();
  const placement = frame && placePillPanel({ ...anchor, x: anchor.x - frame.x, y: anchor.y - frame.y }, frame.width, frame.height, panelWidth);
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
      <Pressable onPress={onClose} accessible={false} importantForAccessibility="no"
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
      {placement && <Animated.View testID={testID} accessibilityViewIsModal
        style={{ position: "absolute", ...placement, opacity,
          backgroundColor: theme.colors.surface1, borderColor: theme.colors.border,
          borderWidth: 1, borderRadius: 10, overflow: "hidden" }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 12, paddingRight: 5, paddingVertical: 3 }}>
          {panelTitle && <Text accessibilityRole="header" style={{ flex: 1, minWidth: 0,
            fontSize: theme.fontSize?.sm ?? 13, fontWeight: "600", color: theme.colors.foreground }}>{panelTitle}</Text>}
          <Pressable ref={mountCloseButton} accessibilityRole="button" accessibilityLabel="关闭汇总" onPress={onClose}
            style={{ marginLeft: "auto", alignItems: "center", justifyContent: "center", minWidth: 36, minHeight: 36, borderRadius: 6 }}>
            <Icon name="X" color={theme.colors.foregroundMuted} size={pillIconSize} />
          </Pressable>
        </View>
        <View style={{ flexShrink: 1, minHeight: 0 }}>{children}</View>
      </Animated.View>}
    </View>
  </Modal>;
}
