import type { PluginComposerPillItemProps, PluginPopoverProps } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { pillBody, pillIconSize, pillInlineChrome, pillLabelStyle } from "./pill-style.tsx";

type Props = PluginComposerPillItemProps;
type Anchor = { x: number; y: number; width: number; height: number };
type Group = { widths: Map<symbol, number>; listeners: Set<() => void> };
const groups = new Map<string, Group>();

function getGroup(key: string): Group {
  let group = groups.get(key);
  if (!group) {
    group = { widths: new Map(), listeners: new Set() };
    groups.set(key, group);
  }
  return group;
}

function usePillWidth(key: string) {
  const [id] = useState(() => Symbol());
  const group = getGroup(key);
  const width = useSyncExternalStore(listener => {
    group.listeners.add(listener);
    return () => { group.listeners.delete(listener); };
  }, () => Math.max(0, ...group.widths.values()));
  useEffect(() => () => {
    if (group.widths.delete(id)) for (const notify of group.listeners) notify();
    if (group.widths.size === 0 && group.listeners.size === 0) groups.delete(key);
  }, [group, id, key]);
  return { width, measure(content: number) {
    const measured = Math.ceil(content) + pillInlineChrome;
    if (group.widths.get(id) === measured) return;
    group.widths.set(id, measured);
    for (const notify of group.listeners) notify();
  } };
}

type Content = (frame: PluginPopoverProps) => ReactNode;
type Part = { icon?: ReactNode; text?: string; measureAs?: string };
const row = { flexDirection: "row", flexShrink: 0, alignItems: "center", gap: 3 } as const;

export function Capsule({ item, label, testID, parts, content, restore, onPress }: {
  item: Props; label: string; testID: string; parts: readonly Part[]; content?: Content;
  restore?: (open: () => void) => ReactNode;
  onPress?: () => void;
}) {
  const button = useRef<View>(null);
  const opened = useRef(false);
  const [anchor, setAnchor] = useState<Anchor>();
  const [active, setActive] = useState(false);
  const { width, height } = useWindowDimensions();
  const sizing = usePillWidth(JSON.stringify([item.host.id, item.workspaceId, item.agentId]));
  function close() {
    opened.current = false;
    setAnchor(undefined);
    requestAnimationFrame(() => button.current?.focus());
  }
  useEffect(() => { setAnchor(undefined); opened.current = false; }, [width, height]);
  useEffect(() => () => { opened.current = false; }, []);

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
  const renderParts = (measuring: boolean) => parts.map(({ icon, text, measureAs }, index) =>
    <View key={index} style={row}>
      {measuring && icon ? <View style={{ width: pillIconSize, height: pillIconSize }} /> : icon}
      {text !== undefined && <Text numberOfLines={1} style={textStyle}>{measuring ? measureAs ?? text : text}</Text>}
    </View>);
  // Reserve space for the outer shell; never insert that reserve between visible items.
  const body = <>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      onLayout={event => sizing.measure(event.nativeEvent.layout.width)} style={[row, { opacity: 0 }]}>
      {renderParts(true)}
    </View>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      testID={`${testID}-contents`} style={[StyleSheet.absoluteFill, row, { justifyContent: "center" }]}>
      {renderParts(false)}
    </View>
  </>;
  const chrome = [pillBody(item.theme), { width: sizing.width || undefined, justifyContent: "center" as const }];
  if (!content) return <View testID={testID} accessible accessibilityLabel={label} style={chrome}>{body}</View>;
  return <>
    {restore?.(open)}
    <Pressable ref={button} collapsable={false} testID={testID} accessibilityRole="button"
      accessibilityLabel={label} accessibilityState={item.layout.compact ? undefined : { expanded: !!anchor }}
      onPress={() => { onPress?.(); open(); }} onHoverIn={() => setActive(true)} onHoverOut={() => setActive(false)}
      onFocus={() => setActive(true)} onBlur={() => setActive(false)}
      style={({ pressed }) => [...chrome,
        (active || pressed || anchor) && { backgroundColor: item.theme.colors.surface2 }]}>
      {body}
    </Pressable>
    {anchor && <AnchoredSurface anchor={anchor} theme={item.theme} onClose={close} testID={`${testID}-popover`}>
      {content({ ...item, close })}
    </AnchoredSurface>}
  </>;
}

function AnchoredSurface({ anchor, theme, onClose, testID, children }: {
  anchor: Anchor; theme: Props["theme"]; onClose(): void; testID: string; children: ReactNode;
}) {
  const opacity = useRef(new Animated.Value(1)).current;
  const { width, height } = useWindowDimensions();
  const panelWidth = Math.min(320, width - 16);
  const center = anchor.x + anchor.width / 2;
  const left = Math.max(8, Math.min(center - panelWidth / 2, width - panelWidth - 8));
  const above = anchor.y >= Math.min(180, height - anchor.y - anchor.height);
  const maxHeight = Math.max(0, Math.min(440, above ? anchor.y - 16 : height - anchor.y - anchor.height - 16));
  useEffect(() => {
    let mounted = true;
    const fade = Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true, isInteraction: false });
    void AccessibilityInfo.isReduceMotionEnabled().then(reduced => {
      if (mounted && !reduced) { opacity.setValue(0); fade.start(); }
    }).catch(() => {});
    return () => { mounted = false; fade.stop(); };
  }, [opacity]);
  return <Modal transparent visible animationType="none" onRequestClose={onClose}>
    <View style={{ flex: 1 }}>
      <Pressable onPress={onClose} accessible={false} importantForAccessibility="no"
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }} />
      <Animated.View testID={testID} accessibilityViewIsModal
        style={{ position: "absolute", left, width: panelWidth, maxHeight, opacity,
          ...(above ? { bottom: height - anchor.y + 8 } : { top: anchor.y + anchor.height + 8 }),
          backgroundColor: theme.colors.surface1, borderColor: theme.colors.border,
          borderWidth: 1, borderRadius: 10, overflow: "hidden" }}>
        {children}
      </Animated.View>
    </View>
  </Modal>;
}
