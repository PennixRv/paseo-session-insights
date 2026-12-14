import {
  useComposers, useHosts, useWorkspaceLayout, type PluginClientContext, type PluginHostProps, type PluginHostNavigationActions,
} from "@getpaseo/plugin/client";
import { AgentChat, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, findNodeHandle, Pressable, Text, useWindowDimensions, View, type ScrollView as ScrollViewHandle, type StyleProp, type ViewStyle } from "react-native";
import { collaborationRpc, type DelegationActivityRow, type TeamworkActivityRow } from "../shared/collaboration.ts";
import { collaborationPill, delegationRowKey as dKey, delegationStages, selectedDelegationRow, teamworkPanelRows, teamworkRowText, teamworkStages, type CollaborationKind as Kind, type CollaborationMark } from "./collaboration-presentation.ts";
import { observeCollaboration } from "./collaboration-state.ts";
import type { SessionBinding } from "./focus.ts";
import type { Target } from "../shared/metrics.ts";

const names = { delegation: "并行委派", teamwork: "Teamwork" };
const icons = { delegation: "Workflow", teamwork: "UsersRound" } as const;
const tKey = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.member]);
const dDone = (row: DelegationActivityRow) => delegationStages[row.stage].terminal;
const tDone = (row: TeamworkActivityRow) => teamworkStages[row.state].terminal;
const quiet = () => () => {};
const unset = () => undefined;

type Colors = PluginHostProps["theme"]["colors"];
const marks: Record<CollaborationMark, { name: string; color: keyof Colors }> = {
  blocked: { name: "CircleAlert", color: "statusWarning" },
  running: { name: "LoaderCircle", color: "accent" },
  review: { name: "ClipboardCheck", color: "accent" },
  reconciling: { name: "Hourglass", color: "foregroundMuted" },
  pending: { name: "CircleDashed", color: "foregroundMuted" },
  preparing: { name: "CirclePlus", color: "foregroundMuted" },
  idle: { name: "CirclePause", color: "foregroundMuted" },
  done: { name: "CircleCheck", color: "statusSuccess" },
  failed: { name: "CircleX", color: "statusDanger" },
};

function RunningMark({ color }: { color: string }) {
  const [angle] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const motion = Animated.loop(Animated.timing(angle, {
      toValue: 1, duration: 1500, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    let mounted = true;
    function setReduced(reduced: boolean) {
      if (!mounted) return;
      motion.stop();
      angle.setValue(0);
      if (!reduced) motion.start();
    }
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => { mounted = false; subscription.remove(); motion.stop(); };
  }, [angle]);
  return <Animated.View style={{ transform: [{ rotate: angle.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] }) }] }}>
    <Icon name={marks.running.name} size={14} color={color} />
  </Animated.View>;
}

function StatusMark({ mark, colors }: { mark: CollaborationMark; colors: Colors }) {
  const icon = marks[mark];
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
    style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
    {mark === "running" ? <RunningMark color={colors[icon.color]} /> : <Icon name={icon.name} size={14} color={colors[icon.color]} />}
  </View>;
}

function TrackButton({ label, highlight, testID, busy, onPress, rowRef, style, children }: {
  label: string; highlight: string; testID?: string; busy?: boolean; onPress: () => void;
  rowRef?: (row: View | null) => void; style?: StyleProp<ViewStyle>; children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return <Pressable ref={rowRef} testID={testID} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={busy ? { busy: true } : undefined} onPress={onPress}
    onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
    style={({ pressed }) => [style, (hovered || focused || pressed) && { backgroundColor: highlight }]}>
    {children}
  </Pressable>;
}

function focusRow(row: View | null) {
  if (!row) return;
  if (typeof row.focus === "function") row.focus();
  const node = findNodeHandle(row);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}

type Observer = ReturnType<typeof observeCollaboration>;
type Props = PluginHostProps & Target;
type ActivityPosition = { row: string; offset: number };
type PanelProps = Props & {
  kind: Kind; close?: () => void; historyPage?: boolean;
  position?: ActivityPosition;
  openCompactChat?: (row: DelegationActivityRow, controller: string, position: ActivityPosition) => void;
  openLegacy?: (row: DelegationActivityRow, controller: string) => void;
};

export function installCollaboration(
  client: PluginClientContext,
  getEntry: (agentId: string) => SessionBinding | undefined,
  subscribe: (listener: () => void) => () => void,
) {
  const sessions = new Map<string, { entry: SessionBinding; read: Observer }>();
  const canRestoreActivity = typeof useComposers === "function" && typeof client.composers === "function";
  let activityVisit = 0;
  let activityReturn: { id: string; entry: SessionBinding; position: ActivityPosition; entered: boolean } | undefined;

  function useReading(props: Props, visible = true) {
    const entry = useSyncExternalStore(subscribe, () => getEntry(props.agentId));
    const observer = entry?.runtimeId && entry.serverId === props.host.id && entry.workspaceId === props.workspaceId
      ? sessions.get(props.agentId)?.entry === entry ? sessions.get(props.agentId)?.read : undefined
      : undefined;
    const status = useHosts().find(host => host.serverId === props.host.id)?.status;
    const online = status === "online" || status === undefined;
    const current = useSyncExternalStore(observer?.subscribe ?? quiet, observer?.get ?? unset);
    useEffect(() => visible && online && observer ? observer.attach() : undefined, [observer, online, visible]);
    return { observer, current, entry, online };
  }

  const screenId = "delegation-native-fallback";
  const stopLegacyScreen = client.addScreen({
    id: screenId,
    title: "委派会话",
    Component: props => <LegacyConversation {...props} agentId={props.params.controllerAgent ?? ""}
      workspaceId={props.params.workspaceId ?? ""} rowKey={props.params.row ?? ""}
      controller={props.params.controller ?? ""} navigation={props.navigation} />,
  });
  const compactChatScreen = "delegation-conversation";
  const stopCompactChat = client.addScreen({
    id: compactChatScreen,
    title: params => params.title?.trim() || "委派会话",
    Component: props => <CompactConversation {...props}
      agentId={props.params.agentId ?? ""} workspaceId={props.params.workspaceId ?? ""}
      rowKey={props.params.row ?? ""} controller={props.params.controller ?? ""} visit={props.params.visit} />,
  });

  function openCompactConversation(openScreen: PluginClientContext["openScreen"], target: Partial<Target>, restore?: SessionBinding) {
    return (row: DelegationActivityRow, controller: string, position: ActivityPosition) => {
      const visit = restore && canRestoreActivity ? String(++activityVisit) : undefined;
      activityReturn = visit && restore ? { id: visit, entry: restore, position, entered: false } : undefined;
      openScreen({
        screenId: compactChatScreen,
        params: { agentId: target.agentId ?? "", workspaceId: target.workspaceId ?? "",
          row: dKey(row), controller, title: row.title, ...(visit ? { visit } : {}) },
      });
    };
  }

  // The host closes the sheet on navigation. Reopen it only after this chat took focus
  // away and the same bound composer is back on screen.
  function TrackActivityVisit({ visit }: { visit: string }) {
    const focused = useComposers({ focused: true })[0];
    useEffect(() => {
      if (!focused && !client.composers({ focused: true })[0] && activityReturn?.id === visit) {
        activityReturn.entered = true;
      }
    }, [focused, visit]);
    return null;
  }

  function RestoreActivity({ entry, open }: { entry: SessionBinding; open: (position: ActivityPosition) => void }) {
    const focused = useComposers({ focused: true })[0];
    useEffect(() => {
      if (!focused || !activityReturn?.entered || activityReturn.entry !== entry) return;
      if (focused !== client.composers({ focused: true })[0]) return;
      const { position } = activityReturn;
      activityReturn = undefined;
      if (focused === client.composers({ agentId: entry.agentId })[0]) open(position);
    }, [entry, focused, open]);
    return null;
  }

  function CompactConversation(props: Props & { rowKey: string; controller: string; visit?: string }) {
    const { current, online } = useReading(props);
    const row = online && !current?.stale ? selectedDelegationRow(current?.value?.delegation, {
      key: props.rowKey, controller: props.controller,
    }) : undefined;
    return <>
      {canRestoreActivity && props.visit && <TrackActivityVisit visit={props.visit} />}
      {row?.conversation && typeof AgentChat === "function"
        ? <AgentChat testID="delegation-native-conversation" hostId={props.host.id} agentId={row.conversation.agentId} composer={false} />
        : <View style={{ padding: 16 }}>
          <Text accessibilityLiveRegion="polite" style={{ color: props.theme.colors.foregroundMuted }}>
            {online && (!current?.value || current.refreshing) ? "正在读取会话…" : "当前会话绑定无法核对。"}
          </Text>
        </View>}
    </>;
  }

  function LegacyConversation(props: Props & { rowKey: string; controller: string; navigation?: PluginHostNavigationActions }) {
    const { current, online, observer } = useReading(props);
    const view = current?.value?.delegation;
    const row = online && !current?.stale && view?.controller === props.controller
      ? view?.rows.find(item => dKey(item) === props.rowKey) : undefined;
    const target = row?.conversation;
    return <View style={{ padding: 16, gap: 8 }}>
      <Text style={{ color: props.theme.colors.foreground }}>
        {target ? "此客户端将按 Paseo 原有标签规则打开会话。" : "暂无法核对会话绑定。"}
      </Text>
      {target && props.navigation && <Pressable accessibilityRole="button" style={{ minHeight: 44 }}
        onPress={() => {
          void observer?.refresh().then(latest => {
            const projected = latest.value?.delegation;
            const now = projected?.controller === props.controller
              ? projected?.rows.find(item => dKey(item) === props.rowKey)?.conversation : undefined;
            if (!latest.stale && now?.agentId === target.agentId && now.workspaceId === target.workspaceId)
              props.navigation?.openAgent({ serverId: props.host.id, agentId: now.agentId });
          });
        }}>
        <Text style={{ color: props.theme.colors.accent }}>使用 Paseo 打开会话</Text>
      </Pressable>}
    </View>;
  }

  function Panel(props: PanelProps) {
    const { kind, theme, layout, close } = props;
    const { colors } = theme;
    const { observer, current, entry, online } = useReading(props);
    const view = current?.value?.[kind];
    const delegation = current?.value?.delegation;
    const team = current?.value?.teamwork;
    const [history, setHistory] = useState(Boolean(props.historyPage));
    type Selection = { key: string; controller: string | null } &
      ({ type: "chat"; address: NonNullable<DelegationActivityRow["conversation"]> } | { type: "evidence" });
    const [selection, setSelection] = useState<Selection>();
    const [message, setMessage] = useState("");
    const [opening, setOpening] = useState<string>();
    const list = useRef<ScrollViewHandle>(null);
    const listOffset = useRef(0);
    const rowRefs = useRef(new Map<string, View>());
    const restoredPosition = useRef(false);
    const liveness = useRef(true);
    const pressing = useRef(false);
    const selected = selectedDelegationRow(delegation, selection);
    const latestConversation = selected?.conversation;
    const conversation = online && !current?.stale && selection?.type === "chat" &&
      selection.address.agentId === latestConversation?.agentId &&
      selection.address.workspaceId === latestConversation.workspaceId ? latestConversation : null;
    const { height } = useWindowDimensions();
    const panelHeight = layout.compact ? Math.min(580, Math.floor(height * 0.65)) : Math.min(440, Math.floor(height * 0.65));
    useEffect(() => {
      liveness.current = true;
      return () => { liveness.current = false; };
    }, []);
    useEffect(() => {
      setSelection(undefined);
      setHistory(Boolean(props.historyPage));
      setMessage("");
      setOpening(undefined);
      listOffset.current = 0;
    }, [observer, props.historyPage]);

    function back() {
      if (selected && dDone(selected)) setHistory(true);
      setSelection(undefined);
      const key = selection?.key;
      const offset = listOffset.current;
      requestAnimationFrame(() => {
        list.current?.scrollTo({ y: offset, animated: false });
        if (key) focusRow(rowRefs.current.get(key) ?? null);
      });
    }

    async function open(row: DelegationActivityRow, evidence = false) {
      if (pressing.current) return;
      if (evidence || !row.conversation || !observer || !online || current?.stale) {
        setSelection({ key: dKey(row), type: "evidence", controller: delegation?.controller ?? null });
        return;
      }
      pressing.current = true;
      setOpening(dKey(row));
      try {
        const checked = await observer.refresh();
        if (!liveness.current || getEntry(props.agentId) !== entry) return;
        const verified = checked.value?.delegation;
        const latest = verified?.controller === delegation?.controller
          ? verified?.rows.find(item => dKey(item) === dKey(row)) : undefined;
        if (checked.stale || !latest?.conversation ||
            latest.conversation.agentId !== row.conversation.agentId ||
            latest.conversation.workspaceId !== row.conversation.workspaceId) {
          setMessage("会话绑定已变更或暂不可核对。");
          return;
        }
        setMessage("");
        if (props.openCompactChat && verified?.controller && typeof AgentChat === "function") {
          props.openCompactChat(latest, verified.controller, { row: dKey(latest), offset: listOffset.current });
          return;
        }
        setSelection({ key: dKey(latest), type: "chat", controller: verified?.controller ?? null,
          address: latest.conversation });
      } finally {
        pressing.current = false;
        if (liveness.current) setOpening(undefined);
      }
    }

    const messageStyle = { color: colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 14 };
    const titleStyle = { color: colors.foreground, fontSize: theme.fontSize?.base ?? 15 };
    const itemHeight = layout.compact ? 44 : 32;
    const rowStyle = { minHeight: itemHeight, paddingHorizontal: 8, paddingVertical: layout.compact ? 8 : 4,
      flexDirection: "row" as const, alignItems: "center" as const, gap: 8, borderRadius: 6 };
    const action = (label: string, onPress: () => void, icon?: string) =>
      <TrackButton label={label} onPress={onPress} highlight={colors.surface2}
        style={{ minWidth: itemHeight, minHeight: itemHeight, paddingHorizontal: 8, justifyContent: "center", alignItems: "center", borderRadius: 6 }}>
        {icon ? <Icon name={icon} size={16} color={colors.foregroundMuted} /> : <Text style={messageStyle}>{label}</Text>}
      </TrackButton>;

    function existingTab(id: string, workspaceId: string) {
      if (workspaceId !== props.workspaceId || typeof client.workspaceLayout !== "function") return undefined;
      const hostLayout = client.workspaceLayout(workspaceId);
      const state = hostLayout.get();
      const matches = state.tabs.filter(tab => tab.panelId === "paseo/agent" && tab.params.agentId === id &&
        (tab.paneId === null || state.panes.some(pane => pane.id === tab.paneId && pane.kind === "main")));
      if (matches.length === 1) return { tabId: matches[0].id, hostLayout };
    }
    const existing = conversation ? existingTab(conversation.agentId, conversation.workspaceId) : undefined;
    const dRows = online && !current?.stale ? delegation?.rows ?? [] : [];
    const tRows = online && !current?.stale ? team?.rows ?? [] : [];
    const entries = kind === "delegation" ? dRows.length : tRows.length;
    const closed = kind === "delegation" ? dRows.filter(dDone).length : tRows.filter(tDone).length;
    const warning = online && current?.refreshing ? "正在更新状态…"
      : !entry?.runtimeId || !online || current?.stale ? "当前会话状态无法核对。"
      : !view ? "正在读取…"
        : view.coverage === "unavailable" ? "暂无法读取状态。"
          : view.coverage === "partial" ? "只读到部分状态。" : "";
    const dVisible = props.historyPage ? dRows.filter(row => history ? dDone(row) : !dDone(row)) : dRows.filter(row => !dDone(row) || selection?.key === dKey(row));
    const tVisible = teamworkPanelRows(tRows, Boolean(props.historyPage && history));
    const visibleCount = kind === "delegation" ? dVisible.length : tVisible.length;

    return <View style={{ height: selection ? panelHeight : undefined, maxHeight: panelHeight, minWidth: 0 }}>
      {selection && <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, borderBottomWidth: 1, borderColor: colors.border }}>
        {action("返回列表", back, "ArrowLeft")}
        <Text accessibilityRole="header" numberOfLines={1} style={{ ...titleStyle, flex: 1 }}>
          {selected?.title ?? "委派会话"}
        </Text>
        {selection?.type === "chat" && existing && action("定位已打开的会话", () => {
          if (!conversation) return;
          const currentTab = existingTab(conversation.agentId, conversation.workspaceId);
          if (!currentTab || currentTab.tabId !== existing.tabId) return;
          currentTab.hostLayout.focus(currentTab.tabId);
          close?.();
        }, "PanelsTopLeft")}
      </View>}
      <ScrollView ref={list} style={selection ? { display: "none" } : { flexShrink: 1 }}
        onContentSizeChange={props.position && ((_width, height) => {
          const position = props.position;
          if (!position || !height || restoredPosition.current || !dVisible.length) return;
          restoredPosition.current = true;
          list.current?.scrollTo({ y: position.offset, animated: false });
          focusRow(rowRefs.current.get(position.row) ?? null);
        })}
        onScroll={event => { if (!selection) listOffset.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={32}
        contentContainerStyle={{ padding: 4 }}>
        {!!(message || warning) && <View style={rowStyle}>
          <Text accessibilityLiveRegion="polite" style={{ ...messageStyle, flex: 1 }}>{message || warning}</Text>
          {online && observer && action("刷新", () => { setMessage(""); void observer.refresh(); })}
        </View>}
        {!warning && visibleCount === 0 && <Text style={[messageStyle, { padding: 8 }]}>
          {props.historyPage && history ? "没有已结束的记录" : "没有未结活动"}
        </Text>}
        {kind === "delegation" ? dVisible.map(row => {
          const key = dKey(row);
          const status = delegationStages[row.stage];
          const canOpenChat = Boolean(row.conversation && online && !current?.stale);
          const details = `${status.label}${row.archived ? " · 会话已归档" : ""}`;
          return <View key={key} style={{ flexDirection: "row", alignItems: "center" }}>
            <TrackButton rowRef={element => { if (element) rowRefs.current.set(key, element); else rowRefs.current.delete(key); }}
              label={`${row.title}，${details}，${canOpenChat ? "打开会话" : "查看工作包证据"}`}
              onPress={() => { void open(row); }} testID="delegation-activity-row" busy={opening === key}
              highlight={colors.surface2} style={[rowStyle, { flex: 1 }]}>
              <StatusMark mark={opening === key ? "running" : status.mark} colors={colors} />
              <Text numberOfLines={1} style={[titleStyle, { flex: 1 }]}>
                {row.title}<Text style={messageStyle}> · {details}</Text>
              </Text>
            </TrackButton>
            {canOpenChat && action(`查看${row.title}的工作包证据`, () => { void open(row, true); }, "FileText")}
          </View>;
        }) : tVisible.map(row => {
          const { title, status } = teamworkRowText(row);
          return <View key={tKey(row)} testID="teamwork-activity-row" style={rowStyle} accessible
            accessibilityLabel={`${title}，${status}`}>
            <StatusMark mark={teamworkStages[row.state].mark} colors={colors} />
            <Text numberOfLines={1} style={[titleStyle, { flex: 1 }]}>
              {title}<Text style={messageStyle}> · {status}</Text>
            </Text>
          </View>;
        })}
        {props.historyPage && closed > 0 && <TrackButton label={history ? "查看未结活动" : `查看已结束（${closed}）`}
          highlight={colors.surface2} onPress={() => setHistory(!history)} style={rowStyle}>
          <Icon name={history ? "List" : "History"} size={14} color={colors.foregroundMuted} />
          <Text style={messageStyle}>{history ? "查看未结活动" : `查看已结束（${closed}）`}</Text>
        </TrackButton>}
        {kind === "delegation" && delegation?.more && <Text style={messageStyle}>仅显示已核对的前 {entries} 项。</Text>}
        {kind === "teamwork" && team?.more && <Text style={messageStyle}>仅显示前 {entries} 项，胶囊计数含已核对的其他记录。</Text>}
      </ScrollView>
      {selection && <View style={{ flex: 1, minHeight: 0 }}>
        {selection.type === "chat" && conversation && typeof AgentChat === "function"
          ? <AgentChat testID="delegation-native-conversation" hostId={props.host.id} agentId={conversation.agentId} composer={false} />
          : <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
            {selection.type === "chat" && <Text style={messageStyle}>
              {conversation ? "当前 Paseo 客户端没有内嵌查看能力。"
                : online && (!current?.value || current.refreshing) ? "正在读取会话…" : "当前会话绑定无法核对。"}
            </Text>}
            {selection.type === "chat" && conversation && selected && props.openLegacy && delegation?.controller &&
              action("使用 Paseo 打开会话", () => props.openLegacy?.(selected, delegation.controller!))}
            {selected && <Text selectable style={messageStyle}>任务记录：{selected.evidence}</Text>}
            {selected?.review?.headCommit && <Text selectable style={messageStyle}>提交：{selected.review.headCommit}</Text>}
            {selected?.review && <Text style={messageStyle}>
              {selected.review.checks} 项检查记录 · {selected.review.limitations} 项限制 · {selected.review.remaining} 项未结
            </Text>}
          </ScrollView>}
      </View>}
    </View>;
  }

  const namesByKind = ["delegation", "teamwork"] as const;
  const stopHistory = namesByKind.flatMap(kind => {
    const id = `${kind}-history`;
    const title = `${names[kind]}记录`;
    return [
      client.addScreen({ id, title, Component: props => <Panel {...props} kind={kind} historyPage
        agentId={props.params.agentId ?? ""} workspaceId={props.params.workspaceId ?? ""}
        openCompactChat={kind === "delegation" && props.layout.compact && typeof props.openScreen === "function"
          ? openCompactConversation(props.openScreen, props.params) : undefined}
        openLegacy={(row, controller) => props.openScreen({ screenId, params: {
          controllerAgent: props.params.agentId, workspaceId: props.params.workspaceId, row: dKey(row), controller,
        } })} /> }),
      client.addCommandCenterItem({ id, context: "agent", title, icon: icons[kind],
        onSelect: ({ agent, workspace, openScreen }) => openScreen({ screenId: id, params: {
          agentId: agent.id, workspaceId: workspace.id,
        } }) }),
    ];
  });
  const dispose = typeof client.addComposerPillItem === "function" ? namesByKind.map(kind =>
    client.addComposerPillItem({
      id: kind === "delegation" ? "delegation-activity" : "teamwork-activity",
      title: names[kind],
      Component: props => {
        const visible = useWorkspaceLayout(props.workspaceId, state => {
          const tabs = state.tabs.filter(tab => tab.panelId === "paseo/agent" && tab.params.agentId === props.agentId);
          return !tabs.length || tabs.some(tab => props.layout.compact ? state.focusedTabId === tab.id :
            state.panes.some(pane => pane.kind === "main" && pane.activeTabId === tab.id));
        });
        const { current, online, entry } = useReading(props, visible);
        const { colors } = props.theme;
        const presentation = collaborationPill(kind, current?.value, current?.stale ?? false, online, current?.refreshing);
        if (!visible || !entry?.runtimeId || !presentation) return null;
        const { parts, uncertain } = presentation;
        const label = [names[kind], ...parts.map(part => `${part.label} ${part.count}`),
          uncertain ? current?.refreshing && online ? "正在更新状态" : "状态未完整核对" : ""].filter(Boolean).join("，");
        function openActivity(position?: ActivityPosition) {
          props.openPopover(frame => <Panel {...frame} agentId={props.agentId} workspaceId={props.workspaceId}
            kind={kind} position={position}
            openCompactChat={kind === "delegation" && frame.layout.compact && typeof frame.openScreen === "function"
              ? openCompactConversation(frame.openScreen, props, entry) : undefined}
            openLegacy={(row, controller) => {
              frame.close();
              frame.openScreen({ screenId, params: { controllerAgent: props.agentId, workspaceId: props.workspaceId,
                row: dKey(row), controller } });
            }} />);
        }
        return <>
          {canRestoreActivity && kind === "delegation" && props.layout.compact && <RestoreActivity entry={entry} open={openActivity} />}
          {/* The public ComposerPill clips its icon slot; each state needs its own icon and count. */}
          <TrackButton testID={`${kind}-pill`} label={label} highlight={colors.surface2} onPress={() => openActivity()}
            style={{ minHeight: 32, flexDirection: "row", alignItems: "center",
              paddingHorizontal: 12, paddingVertical: 4, borderRadius: 16, borderWidth: 1, borderColor: colors.border,
              backgroundColor: colors.surface1 }}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
              style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Icon name={icons[kind]} size={14} color={colors.foregroundMuted} />
              {parts.map(part => <View key={part.label} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <StatusMark mark={part.mark} colors={colors} />
                <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: props.theme.fontSize?.sm ?? 13, fontVariant: ["tabular-nums"] }}>
                  {part.count > 999 ? "999+" : part.count}
                </Text>
              </View>)}
              {uncertain && (current?.refreshing && online
                ? <RunningMark color={colors.foregroundMuted} />
                : <Icon name="CircleHelp" size={14} color={colors.foregroundMuted} />)}
            </View>
          </TrackButton>
        </>;
      },
    })) : undefined;

  function remove(agentId: string, forget = true) {
    if (activityReturn?.entry.agentId === agentId) activityReturn = undefined;
    sessions.get(agentId)?.read.dispose(forget);
    sessions.delete(agentId);
  }

  const foreground = (state: string | null) => state !== "background" && state !== "inactive";
  const app = AppState.addEventListener("change", state => {
    for (const { read } of sessions.values()) read.setForeground(foreground(state));
  });
  return {
    set(entry: SessionBinding) {
      remove(entry.agentId);
      if (!entry.runtimeId) return;
      const target = { agentId: entry.agentId, workspaceId: entry.workspaceId };
      const binding = JSON.stringify([entry.serverId, entry.workspaceId, entry.agentId, entry.runtimeId]);
      const read = observeCollaboration(entry.runtimeId, () => client.rpc(collaborationRpc, target), undefined, binding);
      read.setForeground(foreground(AppState.currentState));
      sessions.set(entry.agentId, { entry, read });
    },
    remove,
    dispose() {
      app.remove();
      for (const id of sessions.keys()) remove(id);
      dispose?.forEach(stop => stop());
      stopHistory.forEach(stop => stop());
      stopLegacyScreen();
      stopCompactChat();
    },
  };
}
