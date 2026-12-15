import {
  openExternalUrl, useComposers, useHosts, useWorkspaceLayout, type PluginClientContext, type PluginHostProps,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, AppState, findNodeHandle, Pressable, Text, useWindowDimensions, View, type ScrollView as ScrollViewHandle, type StyleProp, type ViewStyle } from "react-native";
import { collaborationRpc, type DelegationActivityRow, type TeamworkActivityRow } from "../shared/collaboration.ts";
import { collaborationPill, delegationRowKey as dKey, delegationStages, newTeamworkFailures, selectedDelegationRow, teamworkPanelRows, teamworkRowText, teamworkStages, type CollaborationKind as Kind, type CollaborationMark } from "./collaboration-presentation.ts";
import { observeCollaboration } from "./collaboration-state.ts";
import type { SessionBinding } from "./focus.ts";
import type { Target } from "../shared/metrics.ts";
import { isLightSurface } from "./metric-grid.tsx";
import { pillIconSize, RunningRing } from "./pill-style.tsx";
import { Capsule } from "./pill.tsx";

const names = { delegation: "Paseo 协作", teamwork: "Trellis 团队协作" };
const icons = { delegation: "Workflow", teamwork: "UsersRound" } as const;
const tKey = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.member]);
const tBatch = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch]);
const dDone = (row: DelegationActivityRow) => delegationStages[row.stage].terminal;
const tDone = (row: TeamworkActivityRow) => teamworkStages[row.state].terminal;
const quiet = () => () => {};
const unset = () => undefined;

type Colors = PluginHostProps["theme"]["colors"];
const marks: Record<Exclude<CollaborationMark, "running">, { name: string; color: keyof Colors }> = {
  blocked: { name: "CircleAlert", color: "statusWarning" },
  review: { name: "ClipboardCheck", color: "accent" },
  reconciling: { name: "Hourglass", color: "foregroundMuted" },
  pending: { name: "Clock", color: "statusWarning" },
  preparing: { name: "CirclePlus", color: "foregroundMuted" },
  idle: { name: "CirclePause", color: "foregroundMuted" },
  done: { name: "CircleCheck", color: "statusSuccess" },
  failed: { name: "CircleX", color: "statusDanger" },
};

function StatusMark({ mark, colors }: { mark: CollaborationMark; colors: Colors }) {
  const light = isLightSurface(colors.surface1);
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
    style={{ width: pillIconSize, height: pillIconSize, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
    {mark === "running" ? <RunningRing color={light ? "#146bad" : "#89c6ff"} singleArc /> :
      <Icon name={marks[mark].name} size={pillIconSize}
        color={mark === "review" ? light ? "#6b4094" : "#d4adff" : colors[marks[mark].color]} />}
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
  kind: Kind; close?: (restoreFocus?: boolean) => void; historyPage?: boolean;
  position?: ActivityPosition;
};

export function installCollaboration(
  client: PluginClientContext,
  getEntry: (agentId: string) => SessionBinding | undefined,
  subscribe: (listener: () => void) => () => void,
) {
  const sessions = new Map<string, { entry: SessionBinding; reads: Record<Kind, Observer> }>();
  const activePanels = new Map<Observer, (failure: { text: string; batch?: string }) => void>();
  const seenFailures = new WeakMap<Observer, { since: number; seen: Set<string> }>();
  const canRestoreActivity = typeof useComposers === "function" && typeof client.composers === "function";
  let activityReturn: { entry: SessionBinding; destination: Target; position: ActivityPosition; entered: boolean } | undefined;

  function useReading(props: Props, kind: Kind, visible = true) {
    const entry = useSyncExternalStore(subscribe, () => getEntry(props.agentId));
    const observer = entry?.runtimeId && entry.serverId === props.host.id && entry.workspaceId === props.workspaceId
      ? sessions.get(props.agentId)?.entry === entry ? sessions.get(props.agentId)?.reads[kind] : undefined
      : undefined;
    const status = useHosts().find(host => host.serverId === props.host.id)?.status;
    const online = status === "online" || status === undefined;
    const current = useSyncExternalStore(observer?.subscribe ?? quiet, observer?.get ?? unset);
    useEffect(() => visible && online && observer ? observer.attach() : undefined, [observer, online, visible]);
    return { observer, current, entry, online };
  }

  function RestoreActivity({ entry, open }: { entry: SessionBinding; open: (position: ActivityPosition) => void }) {
    const focused = useComposers({ focused: true })[0];
    useEffect(() => {
      const visit = activityReturn;
      if (!visit || visit.entry.serverId !== entry.serverId) return;
      if (visit.destination.agentId === entry.agentId && visit.destination.workspaceId === entry.workspaceId &&
          focused && focused === client.composers({ agentId: entry.agentId })[0]) {
        visit.entered = true;
        return;
      }
      if (visit.entry !== entry) return;
      const here = focused && focused === client.composers({ agentId: entry.agentId })[0];
      if (!here || !visit.entered) return;
      activityReturn = undefined;
      open(visit.position);
    }, [entry, focused, open]);
    return null;
  }

  function Panel(props: PanelProps) {
    const { kind, theme, layout, close } = props;
    const { colors } = theme;
    const { observer, current, entry, online } = useReading(props, kind);
    const view = current?.value?.[kind];
    const delegation = current?.value?.delegation;
    const team = current?.value?.teamwork;
    const [history, setHistory] = useState(Boolean(props.historyPage) ||
      Boolean(props.position && delegation?.rows.some(row => dKey(row) === props.position?.row && dDone(row))));
    type Selection = { key: string; controller: string | null };
    const [selection, setSelection] = useState<Selection>();
    const [message, setMessage] = useState("");
    const [failure, setFailure] = useState<{ text: string; batch?: string }>();
    const [historyBatch, setHistoryBatch] = useState<string>();
    const [historyPage, setHistoryPage] = useState<{ number: number; thread: string; rows: TeamworkActivityRow[]; more: boolean }>();
    const [readingHistory, setReadingHistory] = useState(false);
    const [opening, setOpening] = useState<string>();
    const list = useRef<ScrollViewHandle>(null);
    const listOffset = useRef(0);
    const rowRefs = useRef(new Map<string, View>());
    const restoredPosition = useRef(false);
    const liveness = useRef(true);
    const pressing = useRef(false);
    const selected = selectedDelegationRow(delegation, selection);
    const toast = useToast();
    const { height } = useWindowDimensions();
    const panelHeight = layout.compact ? Math.min(580, Math.floor(height * 0.65)) : Math.min(440, Math.floor(height * 0.65));
    useEffect(() => {
      liveness.current = true;
      return () => { liveness.current = false; };
    }, []);
    useEffect(() => {
      if (!observer || kind !== "teamwork") return;
      activePanels.set(observer, setFailure);
      return () => { if (activePanels.get(observer) === setFailure) activePanels.delete(observer); };
    }, [observer, kind]);
    useEffect(() => {
      setSelection(undefined);
      setHistory(Boolean(props.historyPage) ||
        Boolean(props.position && observer?.get().value?.delegation.rows.some(row =>
          dKey(row) === props.position?.row && dDone(row))));
      setMessage("");
      setFailure(undefined);
      setHistoryBatch(undefined);
      setHistoryPage(undefined);
      setOpening(undefined);
      listOffset.current = 0;
    }, [observer, props.historyPage, props.position]);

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
        setSelection({ key: dKey(row), controller: delegation?.controller ?? null });
        return;
      }
      pressing.current = true;
      setOpening(dKey(row));
      try {
        const checked = await client.rpc(collaborationRpc, {
          agentId: props.agentId, workspaceId: props.workspaceId, kind: "delegation", fresh: true,
        });
        if (!liveness.current || getEntry(props.agentId) !== entry) return;
        const verified = checked.delegation;
        const latest = verified.controller === delegation?.controller
          ? verified.rows.find(item => dKey(item) === dKey(row)) : undefined;
        if (checked.thread !== entry?.runtimeId || !verified.controller || !latest?.conversation ||
            latest.conversation.agentId !== row.conversation.agentId ||
            latest.conversation.workspaceId !== row.conversation.workspaceId) {
          setMessage("会话绑定已变更或暂不可核对。");
          return;
        }
        setMessage("");
        if (entry && close && canRestoreActivity)
          activityReturn = { entry, destination: latest.conversation,
            position: { row: dKey(latest), offset: listOffset.current }, entered: false };
        // The target takes focus; don't send it back to the source capsule.
        close?.(false);
        await openExternalUrl(`paseo://h/${encodeURIComponent(props.host.id)}/agent/${encodeURIComponent(latest.conversation.agentId)}`);
      } catch {
        activityReturn = undefined;
        if (!close && liveness.current) setMessage("Paseo 暂时无法打开此会话。");
        else toast.error("Paseo 暂时无法打开此会话。");
      } finally {
        pressing.current = false;
        if (liveness.current) setOpening(undefined);
      }
    }

    const messageStyle = { color: colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 14 };
    const titleStyle = { color: colors.foreground, fontSize: theme.fontSize?.base ?? 15 };
    const statusTextStyle = { ...titleStyle, color: colors.foregroundMuted };
    const itemHeight = layout.compact ? 44 : 32;
    const rowStyle = { minHeight: itemHeight, paddingHorizontal: 8, paddingVertical: layout.compact ? 8 : 4,
      flexDirection: "row" as const, alignItems: "center" as const, gap: 8, borderRadius: 6 };
    const action = (label: string, onPress: () => void, icon?: string) =>
      <TrackButton label={label} onPress={onPress} highlight={colors.surface2}
        style={{ minWidth: itemHeight, minHeight: itemHeight, paddingHorizontal: 8, justifyContent: "center", alignItems: "center", borderRadius: 6 }}>
        {icon ? <Icon name={icon} size={pillIconSize} color={colors.foregroundMuted} /> : <Text style={messageStyle}>{label}</Text>}
      </TrackButton>;

    async function showHistoryPage(number: number) {
      if (number < 1 || readingHistory || !online || !entry?.runtimeId) return;
      if (number === 1) { setHistoryPage(undefined); return; }
      setReadingHistory(true);
      try {
        const result = await client.rpc(collaborationRpc, {
          agentId: props.agentId, workspaceId: props.workspaceId, kind: "teamwork", historyPage: number,
        });
        if (!liveness.current || getEntry(props.agentId) !== entry) return;
        if (result.thread !== entry.runtimeId || !result.teamwork.history) {
          setMessage("暂时无法读取这一页历史。");
          return;
        }
        setMessage("");
        setHistoryPage({ number, thread: result.thread, rows: result.teamwork.history,
          more: result.teamwork.historyMore === true });
        list.current?.scrollTo({ y: 0, animated: false });
      } catch {
        if (liveness.current) setMessage("暂时无法读取这一页历史。");
      } finally {
        if (liveness.current) setReadingHistory(false);
      }
    }

    const dRows = delegation?.rows ?? [];
    const page = historyPage?.thread === entry?.runtimeId ? historyPage : undefined;
    const tRows = (history ? page?.rows ?? team?.history ?? team?.rows : team?.rows) ?? [];
    const entries = kind === "delegation" ? dRows.length : tRows.length;
    const closed = kind === "delegation" ? dRows.filter(dDone).length : (team?.history ?? tRows.filter(tDone)).length;
    const warning = !entry?.runtimeId || !online ? view ? "暂无法更新，显示最近状态。" : "当前会话状态无法核对。"
      : current?.refreshing ? "正在更新状态…"
      : !view ? "正在读取…"
      : current?.stale ? view.coverage === "unavailable" ? "暂无法读取状态。" : "暂无法更新，显示最近状态。"
      : view.coverage === "unavailable" ? "暂无法读取状态。"
      : view.coverage === "partial" ? "只读到部分状态。" : "";
    const dVisible = dRows.filter(row => history ? dDone(row) : !dDone(row));
    const tVisible = teamworkPanelRows(tRows, history).filter(row => !historyBatch || tBatch(row) === historyBatch);
    const visibleCount = kind === "delegation" ? dVisible.length : tVisible.length;

    return <View style={{ height: selection ? panelHeight : undefined, maxHeight: panelHeight, minWidth: 0 }}>
      {selection && <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, borderBottomWidth: 1, borderColor: colors.border }}>
        {action("返回列表", back, "ArrowLeft")}
        <Text accessibilityRole="header" numberOfLines={1} style={{ ...titleStyle, flex: 1 }}>
          {selected?.title ?? "协作者会话"}
        </Text>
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
        {failure && <View style={{ padding: 8, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <StatusMark mark="failed" colors={colors} />
            <Text accessibilityLiveRegion="polite" style={[messageStyle, { flex: 1 }]}>{failure.text}</Text>
          </View>
          {action("查看失败记录", () => {
            setHistoryPage(undefined); setHistoryBatch(failure.batch); setHistory(true); setFailure(undefined);
          })}
        </View>}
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
          const canOpenChat = Boolean(row.conversation && delegation?.controller && online && !current?.stale);
          const details = `${status.label}${row.archived ? " · 会话已归档" : ""}`;
          return <View key={key} style={{ flexDirection: "row", alignItems: "center" }}>
            <TrackButton rowRef={element => { if (element) rowRefs.current.set(key, element); else rowRefs.current.delete(key); }}
              label={`${row.title}，${details}，${canOpenChat ? "打开会话" : "查看工作包证据"}`}
              onPress={() => { void open(row, !canOpenChat); }} testID="delegation-activity-row" busy={opening === key}
              highlight={colors.surface2} style={[rowStyle, { flex: 1 }]}>
            <StatusMark mark={status.mark === "running" && (current?.stale || !online) ? "idle" : status.mark} colors={colors} />
              <Text numberOfLines={1} style={[titleStyle, { flexShrink: 1, minWidth: 0 }]}>{row.title}</Text>
              <Text numberOfLines={1} style={[statusTextStyle, { flexShrink: 1 }]}>· {details}</Text>
            </TrackButton>
            {canOpenChat && action(`查看${row.title}的工作包证据`, () => { void open(row, true); }, "FileText")}
          </View>;
        }) : tVisible.map(row => {
          const { title, status } = teamworkRowText(row, tVisible);
          return <View key={tKey(row)} testID="teamwork-activity-row" style={rowStyle} accessible
            accessibilityLabel={`${title}，${status}`}>
            <StatusMark mark={row.state === "running" && (current?.stale || !online) ? "idle" : teamworkStages[row.state].mark} colors={colors} />
            <Text numberOfLines={1} style={[titleStyle, { flex: 1, minWidth: 0 }]}>{title}</Text>
            <Text numberOfLines={2} style={[statusTextStyle, { flexShrink: 1, maxWidth: "58%" }]}>· {status}</Text>
          </View>;
        })}
        {(history || closed > 0) && <TrackButton label={history ? "查看未结活动" : `查看已结束（${closed}）`}
          highlight={colors.surface2} onPress={() => { setHistoryPage(undefined); setHistoryBatch(undefined); setHistory(!history); }} style={rowStyle}>
          <Icon name={history ? "List" : "History"} size={14} color={colors.foregroundMuted} />
          <Text style={messageStyle}>{history ? "查看未结活动" : `查看已结束（${closed}）`}</Text>
        </TrackButton>}
        {kind === "delegation" && delegation?.more && <Text style={messageStyle}>仅显示已核对的前 {entries} 项。</Text>}
        {kind === "teamwork" && !history && team?.more && <Text style={messageStyle}>仅显示前 {entries} 项，胶囊计数含已核对的其他记录。</Text>}
        {kind === "teamwork" && history && !historyBatch && (page || team?.historyMore) &&
          <View style={[rowStyle, { justifyContent: "space-between" }]}>
            {page && !readingHistory && action("上一页", () => { void showHistoryPage(page.number - 1); })}
            <Text accessibilityLiveRegion="polite" style={messageStyle}>
              {readingHistory ? "正在读取历史…" : `第 ${page?.number ?? 1} 页`}
            </Text>
            {(page?.more ?? team?.historyMore) && !readingHistory && action("下一页", () => { void showHistoryPage((page?.number ?? 1) + 1); })}
          </View>}
      </ScrollView>
      {selection && <View style={{ flex: 1, minHeight: 0 }}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
            {selected && <Text selectable style={messageStyle}>任务记录：{selected.evidence}</Text>}
            {selected?.review?.headCommit && <Text selectable style={messageStyle}>提交：{selected.review.headCommit}</Text>}
            {selected?.review && <Text style={messageStyle}>
              {selected.review.checks} 项检查记录 · {selected.review.limitations} 项限制 · {selected.review.remaining} 项未结
            </Text>}
        </ScrollView>
      </View>}
    </View>;
  }

  const namesByKind = ["delegation", "teamwork"] as const;
  const stopHistory = namesByKind.flatMap(kind => {
    const id = `${kind}-history`;
    const title = `${names[kind]}记录`;
    return [
      client.addScreen({ id, title, Component: props => <Panel {...props} kind={kind} historyPage
        agentId={props.params.agentId ?? ""} workspaceId={props.params.workspaceId ?? ""} /> }),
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
        const returnPosition = useRef<ActivityPosition | undefined>(undefined);
        const visible = useWorkspaceLayout(props.workspaceId, state => {
          const tabs = state.tabs.filter(tab => tab.panelId === "paseo/agent" && tab.params.agentId === props.agentId);
          return !tabs.length || tabs.some(tab => props.layout.compact ? state.focusedTabId === tab.id :
            state.panes.some(pane => pane.kind === "main" && pane.activeTabId === tab.id));
        });
        const { observer, current, online, entry } = useReading(props, kind, visible);
        const toast = useToast();
        useEffect(() => {
          const view = current?.value?.teamwork;
          if (kind !== "teamwork" || !observer || !visible || !online || current?.stale ||
              !view || view.coverage === "unavailable") return;
          const rows = view.history ?? view.rows;
          const previous = seenFailures.get(observer);
          const state = previous ?? { since: view.observedAt, seen: new Set<string>() };
          const failures = newTeamworkFailures(rows, state.since, view.coverage === "complete", state.seen);
          seenFailures.set(observer, state);
          const added = previous ? failures : [];
          if (added.length) {
            const rowText = teamworkRowText(added[0], rows);
            const text = added.length === 1
              ? `${rowText.title}：${rowText.status}`
              : `${added.length} 项工作结算失败，可在记录中查看。`;
            const notifyPanel = activePanels.get(observer);
            const batch = added.every(row => tBatch(row) === tBatch(added[0])) ? tBatch(added[0]) : undefined;
            if (notifyPanel) notifyPanel({ text, batch }); else toast.error(text);
          }
        }, [current, kind, observer, online, toast, visible]);
        const { colors } = props.theme;
        const presentation = collaborationPill(kind, current?.railFallback ?? current?.value,
          Boolean(current?.stale || current?.railFallback), online, current?.refreshing);
        if (!visible || !entry?.runtimeId) return null;
        const { parts, uncertain } = presentation ?? { parts: [], uncertain: false };
        const label = [names[kind], ...parts.map(part => `${part.label} ${part.count}`),
          uncertain ? current?.refreshing && online ? "正在更新状态" : "状态未完整核对" : ""].filter(Boolean).join("，");
        return <Capsule item={props} testID={`${kind}-pill`} label={label} anchoredOnCompact hidden={!presentation}
          panelTitle={names[kind]} panelWidth={props.layout.compact ? 280 : 340}
          restore={canRestoreActivity && kind === "delegation" ? open =>
            <RestoreActivity entry={entry} open={position => { returnPosition.current = position; open(); }} /> : undefined}
          content={frame => {
            const position = returnPosition.current;
            return <Panel {...frame} agentId={props.agentId} workspaceId={props.workspaceId}
            kind={kind} position={position} />;
          }}
          onPress={() => { returnPosition.current = undefined; }}
          parts={[
            { icon: <Icon name={icons[kind]} size={pillIconSize} color={colors.foregroundMuted} /> },
            ...parts.map(part => ({
              icon: <StatusMark mark={part.mark === "running" && (current?.stale || current?.railFallback || !online) ? "idle" : part.mark} colors={colors} />,
              text: part.count > 999 ? "999+" : String(part.count),
            })),
            ...(uncertain ? [{ icon: <Icon name={current?.refreshing && online ? "Clock" : "CircleHelp"}
              size={pillIconSize} color={colors.foregroundMuted} /> }] : []),
          ]} />;
      },
    })) : undefined;

  function remove(agentId: string, forget = true) {
    if (activityReturn?.entry.agentId === agentId) activityReturn = undefined;
    const reads = sessions.get(agentId)?.reads;
    if (reads) for (const read of Object.values(reads)) read.dispose(forget);
    sessions.delete(agentId);
  }

  const foreground = (state: string | null) => state !== "background" && state !== "inactive";
  const app = AppState.addEventListener("change", state => {
    for (const { reads } of sessions.values()) for (const read of Object.values(reads)) read.setForeground(foreground(state));
  });
  return {
    set(entry: SessionBinding) {
      if (sessions.get(entry.agentId)?.entry === entry) return;
      remove(entry.agentId);
      if (!entry.runtimeId) return;
      const target = { agentId: entry.agentId, workspaceId: entry.workspaceId };
      const binding = JSON.stringify([entry.serverId, entry.workspaceId, entry.agentId, entry.runtimeId]);
      const read = (kind: Kind) => observeCollaboration(entry.runtimeId!, () => client.rpc(collaborationRpc, { ...target, kind }),
        undefined, `${binding}:${kind}`, kind);
      const reads = { delegation: read("delegation"), teamwork: read("teamwork") };
      for (const observer of Object.values(reads)) observer.setForeground(foreground(AppState.currentState));
      sessions.set(entry.agentId, { entry, reads });
    },
    remove,
    dispose() {
      app.remove();
      for (const id of sessions.keys()) remove(id);
      dispose?.forEach(stop => stop());
      stopHistory.forEach(stop => stop());
    },
  };
}
