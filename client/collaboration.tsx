import {
  useHosts, type PluginClientContext, type PluginHostProps, type PluginHostNavigationActions,
} from "@getpaseo/plugin/client";
import { AgentChat, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, AppState, Easing, findNodeHandle, Pressable, Text, useWindowDimensions, View } from "react-native";
import { collaborationRpc, type DelegationActivityRow, type TeamworkActivityRow } from "../shared/collaboration.ts";
import { collaborationPill, delegationStages, teamworkStages, type CollaborationKind as Kind } from "./collaboration-presentation.ts";
import { observeCollaboration } from "./collaboration-state.ts";
import type { SessionBinding } from "./focus.ts";
import type { Target } from "../shared/metrics.ts";

const names = { delegation: "并行委派", teamwork: "Teamwork" };
const icons = {
  delegation: { svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="4" height="4" rx="1"/><path d="M10 6v4m-5 4v-2a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v2"/><rect x="3" y="14" width="4" height="4" rx="1"/><rect x="13" y="14" width="4" height="4" rx="1"/></svg>' },
  teamwork: { svg: '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="5" r="2"/><circle cx="4.5" cy="9" r="1.6"/><circle cx="15.5" cy="9" r="1.6"/><path d="M6.5 16v-1a3.5 3.5 0 0 1 7 0v1M2 15a3 3 0 0 1 2.5-2M18 15a3 3 0 0 0-2.5-2"/></svg>' },
};
const dKey = (row: DelegationActivityRow) => JSON.stringify([row.childId, row.binding, row.attempt]);
const tKey = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.member]);
const dDone = (row: DelegationActivityRow) => delegationStages[row.stage].terminal;
const tDone = (row: TeamworkActivityRow) => teamworkStages[row.state].terminal;
const quiet = () => () => {};
const unset = () => undefined;

const markPaths = {
  blocked: '<circle cx="8" cy="8" r="5"/><path d="M8 5.5v2.8m0 2v.1"/>',
  running: '<path d="M8 2.3a5.7 5.7 0 0 1 5.7 5.7M8 13.7A5.7 5.7 0 0 1 2.3 8" /><circle cx="8" cy="8" r="2.4" fill="currentColor" stroke="none"/>',
  review: '<path fill="currentColor" stroke="none" d="M8 3.25 12.75 8 8 12.75 3.25 8Z"/>',
  reconciling: '<path d="M4 5h8M4 11h8M5 5q0 3 3 3t3 3M11 5q0 3-3 3t-3 3"/>',
  pending: '<circle cx="8" cy="8" r="4.75" stroke-dasharray="1.8 2.5"/>',
  preparing: '<circle cx="8" cy="8" r="4.5"/><path d="M8 6v4M6 8h4"/>',
  idle: '<circle cx="8" cy="8" r="3.1"/>',
  done: '<path d="m3.5 8 3 3 6-6"/>',
  failed: '<path d="m5 5 6 6m-6 0 6-6"/>',
};
const marks = Object.fromEntries(Object.entries(markPaths).map(([mark, path]) => [mark, {
  svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`,
}])) as Record<keyof typeof markPaths, { svg: string }>;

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
    <Icon icon={marks.running} size={14} color={color} />
  </Animated.View>;
}

function StatusMark({ mark, colors }: { mark: keyof typeof marks; colors: PluginHostProps["theme"]["colors"] }) {
  const color = mark === "blocked" ? colors.statusWarning : mark === "failed" ? colors.statusDanger
    : mark === "done" || mark === "review" ? colors.statusSuccess
      : mark === "running" || mark === "reconciling" ? colors.accent : colors.foregroundMuted;
  return <View accessible={false} aria-hidden style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
    {mark === "running" ? <RunningMark color={color} /> : <Icon icon={marks[mark]} size={14} color={color} />}
  </View>;
}

function focusRow(row: View | null) {
  if (!row) return;
  if (typeof row.focus === "function") row.focus();
  const node = findNodeHandle(row);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}

type Observer = ReturnType<typeof observeCollaboration>;
type Props = PluginHostProps & Target;
type PanelProps = Props & { kind: Kind; close?: () => void; historyPage?: boolean; openLegacy?: (row: DelegationActivityRow, controller: string) => void };

export function installCollaboration(
  client: PluginClientContext,
  getEntry: (agentId: string) => SessionBinding | undefined,
  subscribe: (listener: () => void) => () => void,
) {
  const sessions = new Map<string, { entry: SessionBinding; read: Observer }>();

  function useReading(props: Props) {
    const entry = useSyncExternalStore(subscribe, () => getEntry(props.agentId));
    const observer = entry?.runtimeId && entry.serverId === props.host.id && entry.workspaceId === props.workspaceId
      ? sessions.get(props.agentId)?.entry === entry ? sessions.get(props.agentId)?.read : undefined
      : undefined;
    const status = useHosts().find(host => host.serverId === props.host.id)?.status;
    const online = status === "online" || status === undefined;
    const current = useSyncExternalStore(observer?.subscribe ?? quiet, observer?.get ?? unset);
    useEffect(() => online && observer ? observer.attach() : undefined, [observer, online]);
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
    const [selection, setSelection] = useState<{ key: string; controller: string | null } &
      ({ type: "chat"; address: NonNullable<DelegationActivityRow["conversation"]> } | { type: "evidence" })>();
    const [message, setMessage] = useState("");
    const rowRefs = useRef(new Map<string, View>());
    const liveness = useRef(true);
    const pressing = useRef(false);
    const selected = selection && selection.controller === delegation?.controller
      ? delegation?.rows.find(row => dKey(row) === selection.key) : undefined;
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
    }, [observer, props.historyPage]);

    function back() {
      setSelection(undefined);
      const key = selection?.key;
      if (key) requestAnimationFrame(() => focusRow(rowRefs.current.get(key) ?? null));
    }

    async function open(row: DelegationActivityRow, evidence = false) {
      if (evidence || !row.conversation || !observer || !online || current?.stale) {
        setSelection({ key: dKey(row), type: "evidence", controller: delegation?.controller ?? null });
        return;
      }
      if (pressing.current) return;
      pressing.current = true;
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
        setSelection({ key: dKey(latest), type: "chat", controller: verified?.controller ?? null,
          address: latest.conversation });
      } finally { pressing.current = false; }
    }

    const messageStyle = { color: colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 14 };
    const titleStyle = { color: colors.foreground, fontSize: theme.fontSize?.base ?? 15, fontWeight: "600" as const };
    const action = (label: string, onPress: () => void, icon?: string) =>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
        style={{ minWidth: 44, minHeight: 44, paddingHorizontal: 8, justifyContent: "center", alignItems: "center" }}>
        {icon ? <Icon name={icon} size={17} color={colors.foreground} /> : <Text style={{ color: colors.accent }}>{label}</Text>}
      </Pressable>;

    function existingTab(id: string, workspaceId: string) {
      if (workspaceId !== props.workspaceId || typeof client.workspaceLayout !== "function") return undefined;
      const hostLayout = client.workspaceLayout(workspaceId);
      const state = hostLayout.get();
      const matches = state.tabs.filter(tab => tab.panelId === "paseo/agent" && tab.params.agentId === id &&
        (tab.paneId === null || state.panes.some(pane => pane.id === tab.paneId && pane.kind === "main")));
      if (matches.length === 1) return { tabId: matches[0].id, hostLayout };
    }
    const existing = conversation ? existingTab(conversation.agentId, conversation.workspaceId) : undefined;
    const dRows = delegation?.rows ?? [];
    const tRows = team?.rows ?? [];
    const entries = kind === "delegation" ? dRows.length : tRows.length;
    const closed = kind === "delegation" ? dRows.filter(dDone).length : tRows.filter(tDone).length;
    const warning = !entry?.runtimeId || !online || current?.stale ? "当前会话状态无法核对。"
      : !view ? "正在读取…"
        : view.coverage === "unavailable" ? "暂无法读取状态。"
          : view.coverage === "partial" ? "只读到部分状态。" : "";

    return <View style={{ height: selection ? panelHeight : undefined, maxHeight: panelHeight, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 8, borderBottomWidth: 1, borderColor: colors.border }}>
        {selection && action("返回列表", back, "ArrowLeft")}
        <Text accessibilityRole="header" numberOfLines={1} style={{ ...titleStyle, flex: 1, paddingLeft: 8 }}>
          {selection && selected ? selected.title : names[kind]}
        </Text>
        {selection?.type === "chat" && existing && action("定位已打开的会话", () => {
          if (!conversation) return;
          const currentTab = existingTab(conversation.agentId, conversation.workspaceId);
          if (!currentTab || currentTab.tabId !== existing.tabId) return;
          currentTab.hostLayout.focus(currentTab.tabId);
          close?.();
        }, "PanelsTopLeft")}
        {close && action("关闭查看", close, "X")}
      </View>
      <ScrollView style={selection ? { display: "none" } : { flexShrink: 1 }}
        contentContainerStyle={{ padding: 12, gap: 4 }}>
        {!!(message || warning) && <View style={{ flexDirection: "row", alignItems: "center" }}>
          <Text accessibilityLiveRegion="polite" style={{ ...messageStyle, flex: 1 }}>{message || warning}</Text>
          {online && observer && action("刷新", () => { setMessage(""); void observer.refresh(); })}
        </View>}
        {!warning && entries === 0 && <Text style={messageStyle}>没有当前记录</Text>}
        {kind === "delegation" ? [...dRows.filter(row => !dDone(row)), ...(history ? dRows.filter(dDone) : [])].map(row => {
          const key = dKey(row);
          return <View key={key} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            <Pressable ref={element => { if (element) rowRefs.current.set(key, element); else rowRefs.current.delete(key); }}
              accessibilityRole="button" accessibilityLabel={`${row.title}，${delegationStages[row.stage].label}`}
              onPress={() => { void open(row); }} testID="delegation-activity-row"
              style={({ pressed }) => ({ minHeight: 48, flex: 1, padding: 8, flexDirection: "row", alignItems: "center", gap: 9,
                borderRadius: 8, backgroundColor: pressed ? colors.surface1 : undefined })}>
              <StatusMark mark={delegationStages[row.stage].mark} colors={colors} />
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text numberOfLines={2} style={titleStyle}>{row.title}</Text>
                <Text style={messageStyle}>{delegationStages[row.stage].label}{row.archived ? " · 会话已归档" : ""}</Text>
              </View>
              {row.conversation && <Icon name="ChevronRight" size={15} color={colors.foregroundMuted} />}
            </Pressable>
            {row.conversation && action(`查看${row.title}的工作包证据`, () => { void open(row, true); }, "FileText")}
          </View>;
        }) : [...tRows.filter(row => !tDone(row)), ...(history ? tRows.filter(tDone) : [])].map(row =>
          <View key={tKey(row)} testID="teamwork-activity-row"
            style={{ minHeight: 48, padding: 8, flexDirection: "row", alignItems: "center", gap: 9 }}>
            <StatusMark mark={teamworkStages[row.state].mark} colors={colors} />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Text numberOfLines={2} style={titleStyle}>{row.assignment ?? row.member ?? row.batch ?? row.channel}</Text>
              <Text style={messageStyle}>
                {[row.channel, row.assignment || row.member ? row.batch : null,
                  row.assignment ? row.member : null, teamworkStages[row.state].label].filter(Boolean).join(" · ")}
              </Text>
            </View>
          </View>)}
        {closed > 0 && action(history ? `收起已结束（${closed}）` : `展开已结束（${closed}）`, () => setHistory(!history))}
        {kind === "delegation" && delegation?.more && <Text style={messageStyle}>仅显示已核对的前 {entries} 项。</Text>}
        {kind === "teamwork" && team?.more && <Text style={messageStyle}>仅显示前 {entries} 项，胶囊计数含已核对的其他记录。</Text>}
      </ScrollView>
      {selection && <View style={{ flex: 1, minHeight: 0 }}>
        {selection.type === "chat" && conversation && typeof AgentChat === "function"
          ? <AgentChat testID="delegation-native-conversation" hostId={props.host.id} agentId={conversation.agentId} composer={false} />
          : <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
            {selection.type === "chat" && <Text style={messageStyle}>
              {conversation ? "当前 Paseo 客户端没有内嵌查看能力。" : "当前会话绑定无法核对。"}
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
        const { current, online, entry } = useReading(props);
        const { colors } = props.theme;
        const presentation = collaborationPill(kind, current?.value, current?.stale ?? false, online);
        if (!entry?.runtimeId || !presentation) return null;
        const { parts, uncertain } = presentation;
        const label = [names[kind], ...parts.map(part => `${part.label} ${part.count}`),
          uncertain ? "状态未完整核对" : ""].filter(Boolean).join("，");
        return <Pressable testID={`${kind}-pill`} accessibilityRole="button" accessibilityLabel={label}
          onPress={() => props.openPopover(frame => <Panel {...frame} agentId={props.agentId} workspaceId={props.workspaceId}
            kind={kind} openLegacy={(row, controller) => {
              frame.close();
              frame.openScreen({ screenId, params: { controllerAgent: props.agentId, workspaceId: props.workspaceId,
                row: dKey(row), controller } });
            }} />)}
          style={({ pressed }) => ({ minHeight: 28, flexDirection: "row", alignItems: "center",
            paddingHorizontal: 8, borderRadius: 20, borderWidth: 1, borderColor: colors.border,
            backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
          <View accessible={false} aria-hidden style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <Icon icon={icons[kind]} size={15} color={colors.foregroundMuted} />
            {parts.map(part => <View key={part.label} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
              <StatusMark mark={part.mark} colors={colors} />
              <Text style={{ color: colors.foreground, fontSize: props.theme.fontSize?.sm ?? 13, fontVariant: ["tabular-nums"] }}>
                {part.count > 999 ? "999+" : part.count}
              </Text>
            </View>)}
            {uncertain && <Icon name="CircleHelp" size={11} color={colors.foregroundMuted} />}
          </View>
        </Pressable>;
      },
    })) : undefined;

  function remove(agentId: string) {
    sessions.get(agentId)?.read.dispose();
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
      const read = observeCollaboration(entry.runtimeId, () => client.rpc(collaborationRpc, target));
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
    },
  };
}
