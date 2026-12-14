import {
  useHosts, type PluginClientContext, type PluginHostProps, type PluginHostNavigationActions,
} from "@getpaseo/plugin/client";
import { AgentChat, Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, findNodeHandle, Pressable, Text, useWindowDimensions, View } from "react-native";
import { collaborationRpc, type Collaboration, type DelegationActivityRow, type TeamworkActivityRow } from "../shared/collaboration.ts";
import { observeCollaboration } from "./collaboration-state.ts";
import type { SessionBinding } from "./focus.ts";
import type { Target } from "../shared/metrics.ts";

type Kind = "delegation" | "teamwork";
const names = { delegation: "并行委派", teamwork: "Teamwork" };
const icons = {
  delegation: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="9.5" y="2.5" width="5" height="4.5" rx="1.15"/><path d="M12 7v4m-6.5 6v-3.5A2.5 2.5 0 0 1 8 11h8a2.5 2.5 0 0 1 2.5 2.5V17"/><path d="m3 16 2.5 2.5L8 16m8 0 2.5 2.5L21 16"/><path d="M3.75 21.5h3.5m9.5 0h3.5"/></svg>' },
  teamwork: { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="4.5" r="2"/><circle cx="4.5" cy="13" r="2"/><circle cx="19.5" cy="13" r="2"/><path d="M9 9a4 4 0 0 1 6 0M2 19a3.5 3.5 0 0 1 5-1.6M22 19a3.5 3.5 0 0 0-5-1.6"/><circle cx="12" cy="14.5" r="3.25"/></svg>' },
};
const delegateLabels: Record<DelegationActivityRow["stage"], string> = {
  preparing: "准备中", pending: "等待接收", running: "执行中", blocked: "需处理",
  candidate: "待验收", reconciling: "待核销", integrated: "已集成", retained: "已保全",
};
const teamLabels: Record<TeamworkActivityRow["state"], string> = {
  queued: "排队", running: "执行中", idle: "空闲", awaiting_review: "报告待审",
  needs_reconciliation: "需恢复", settled: "已结算", settled_failed: "结算失败",
};
const dKey = (row: DelegationActivityRow) => JSON.stringify([row.childId, row.binding, row.attempt]);
const tKey = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.member]);
const dDone = (row: DelegationActivityRow) => row.stage === "integrated" || row.stage === "retained";
const tDone = (row: TeamworkActivityRow) => row.state === "settled" || row.state === "settled_failed";
const quiet = () => () => {};
const unset = () => undefined;

function segments(value: Collaboration | undefined, kind: Kind) {
  if (!value) return [];
  const d = value.delegation.counts;
  const t = value.teamwork.counts;
  const groups = [
    { icon: "TriangleAlert", label: "需处理", count: kind === "delegation" ? d.blocked : t.needs_reconciliation },
    { icon: "PlayCircle", label: "执行中", count: kind === "delegation" ? d.running : t.running },
    { icon: "Diamond", label: kind === "delegation" ? "待验收" : "报告待审",
      count: kind === "delegation" ? d.candidate : t.awaiting_review },
    { icon: "SquareDashed", label: kind === "delegation" ? "待核销" : "空闲",
      count: kind === "delegation" ? d.reconciling : t.idle },
    { icon: "Circle", label: "准备或排队", count: kind === "delegation" ? d.preparing + d.pending : t.queued },
  ].filter(part => part.count > 0);
  const done = kind === "delegation" ? d.integrated + d.retained : t.settled + t.settled_failed;
  return groups.length ? groups : done ? [{ icon: "Check", label: "已结束", count: done }] : [];
}

function focusRow(row: View | null) {
  if (!row) return;
  if (typeof row.focus === "function") row.focus();
  const node = findNodeHandle(row);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}

type Observer = ReturnType<typeof observeCollaboration>;
type Props = PluginHostProps & Target;
type PanelProps = Props & { kind: Kind; close(): void; openLegacy?: (row: DelegationActivityRow, controller: string) => void };

export function installCollaboration(
  client: PluginClientContext,
  getEntry: (agentId: string) => SessionBinding | undefined,
  subscribe: (listener: () => void) => () => void,
) {
  const sessions = new Map<string, { entry: SessionBinding; read: Observer }>();
  const legacy = new Map<string, () => void>();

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
    const [history, setHistory] = useState(false);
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
      setHistory(false);
      setMessage("");
    }, [observer]);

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
          close();
        }, "PanelsTopLeft")}
        {action("关闭查看", close, "X")}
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
              accessibilityRole="button" accessibilityLabel={`${row.title}，${delegateLabels[row.stage]}`}
              onPress={() => { void open(row); }} testID="delegation-activity-row"
              style={({ pressed }) => ({ minHeight: 48, flex: 1, padding: 8, gap: 3,
                borderRadius: 8, backgroundColor: pressed ? colors.surface1 : undefined })}>
              <Text numberOfLines={2} style={titleStyle}>{row.title}</Text>
              <Text style={messageStyle}>{delegateLabels[row.stage]}{row.archived ? " · 会话已归档" : ""}</Text>
            </Pressable>
            {row.conversation && action(`查看${row.title}的工作包证据`, () => { void open(row, true); }, "FileText")}
          </View>;
        }) : [...tRows.filter(row => !tDone(row)), ...(history ? tRows.filter(tDone) : [])].map(row =>
          <View key={tKey(row)} testID="teamwork-activity-row" style={{ padding: 8, gap: 3 }}>
            <Text numberOfLines={2} style={titleStyle}>{row.assignment ?? row.member ?? row.channel}</Text>
            <Text style={messageStyle}>
              {[row.channel, row.batch, row.assignment ? row.member : null, teamLabels[row.state]].filter(Boolean).join(" · ")}
            </Text>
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
  const dispose = typeof client.addComposerPillItem === "function" ? namesByKind.map(kind =>
    client.addComposerPillItem({
      id: kind === "delegation" ? "delegation-activity" : "teamwork-activity",
      title: names[kind],
      Component: props => {
        const { current, online, entry } = useReading(props);
        const { colors } = props.theme;
        const parts = segments(current?.value, kind);
        const view = current?.value?.[kind];
        if (!entry?.runtimeId || (!view && online) ||
            online && !current?.stale && !parts.length && view?.coverage === "complete") return null;
        const uncertain = !online || current?.stale || view?.coverage !== "complete";
        const label = [names[kind], ...parts.map(part => `${part.label} ${part.count}`),
          uncertain ? "状态未完整核对" : ""].filter(Boolean).join("，");
        return <Pressable testID={`${kind}-pill`} accessibilityRole="button" accessibilityLabel={label}
          onPress={() => props.openPopover(frame => <Panel {...frame} agentId={props.agentId} workspaceId={props.workspaceId}
            kind={kind} openLegacy={(row, controller) => {
              frame.close();
              frame.openScreen({ screenId, params: { controllerAgent: props.agentId, workspaceId: props.workspaceId,
                row: dKey(row), controller } });
            }} />)}
          style={({ pressed }) => ({ minHeight: 26, flexDirection: "row", alignItems: "center", gap: 4,
            paddingHorizontal: 7, borderRadius: 20, borderWidth: 1, borderColor: colors.border,
            backgroundColor: colors.surface1, opacity: pressed ? 0.75 : 1 })}>
          <View accessible={false} aria-hidden style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon icon={icons[kind]} size={16} color={colors.foreground} />
            {parts.map(part => <View key={part.label} style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
              <Icon name={part.icon} size={11} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foreground, fontSize: 12, fontVariant: ["tabular-nums"] }}>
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
    legacy.get(agentId)?.();
    legacy.delete(agentId);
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
      if (!dispose && typeof client.addComposerPill === "function") {
        const items = namesByKind.map(kind => client.addComposerPill({
          ...target, id: `${kind}-activity`, button: { title: names[kind], label: " ", icon: icons[kind],
            behavior: { kind: "popover", Content: props => <Panel {...props} {...target} kind={kind} /> } },
        }));
        legacy.set(entry.agentId, () => { for (const item of items) item.remove(); });
      }
    },
    remove,
    dispose() {
      app.remove();
      for (const id of sessions.keys()) remove(id);
      dispose?.forEach(stop => stop());
      stopLegacyScreen();
    },
  };
}
