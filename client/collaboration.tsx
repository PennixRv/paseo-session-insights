import {
  openExternalUrl, useComposers, useHosts, type PluginClientContext, type PluginHostProps,
} from "@getpaseo/plugin/client";
import { copyText, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, AppState, findNodeHandle, Pressable, Text, useWindowDimensions, View, type ScrollView as ScrollViewHandle, type StyleProp, type ViewStyle } from "react-native";
import { collaborationRpc, type DelegationActivityRow, type TeamworkActivityRow } from "../shared/collaboration.ts";
import { activityCoverage, collaborationPill, delegationRowKey as dKey, delegationStages, executionText, historyLabel, lastVerifiedActivity, newTeamworkFailures, selectedDelegationRow, teamworkDisplayTitles, teamworkPanelRows, teamworkRowText, teamworkStages, type CollaborationKind as Kind } from "./collaboration-presentation.ts";
import { observeCollaboration } from "./collaboration-state.ts";
import { sessionBindingKey, type SessionBinding } from "./focus.ts";
import type { Target } from "../shared/metrics.ts";
import { pillIconSize, pillLabelStyle } from "./pill-style.tsx";
import { collaborationIcons } from "./status-glyphs.ts";
import { StatusMark, statusColor } from "./status-mark.tsx";
import { Capsule } from "./pill.tsx";
import { ClippedText, useMetricGrid } from "./metric-grid.tsx";

const names = { delegation: "Paseo 协作", teamwork: "Trellis 小队" };
const panelNames = { delegation: "Paseo Collaboration", teamwork: "Trellis Teamwork" };
const tKey = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch, row.assignment, row.member, row.attempt]);
const tBatch = (row: TeamworkActivityRow) => JSON.stringify([row.scope, row.project, row.channel, row.generation, row.batch]);
const dDone = (row: DelegationActivityRow) => delegationStages[row.stage].terminal;
const quiet = () => () => {};
const unset = () => undefined;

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

  function useReading(props: Props, kind: Kind) {
    const entry = useSyncExternalStore(subscribe, () => getEntry(props.agentId));
    const observer = entry?.runtimeId && entry.serverId === props.host.id && entry.workspaceId === props.workspaceId
      ? sessions.get(props.agentId)?.entry === entry ? sessions.get(props.agentId)?.reads[kind] : undefined
      : undefined;
    const status = useHosts().find(host => host.serverId === props.host.id)?.status;
    const online = status === "online" || status === undefined;
    const current = useSyncExternalStore(observer?.subscribe ?? quiet, observer?.get ?? unset);
    useEffect(() => online && observer ? observer.attach() : undefined, [observer, online]);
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
    const delegation = current?.value?.delegation;
    const team = current?.value?.teamwork;
    const [history, setHistory] = useState(Boolean(props.historyPage) ||
      Boolean(props.position && delegation?.rows.some(row => dKey(row) === props.position?.row && dDone(row))));
    type Selection = { key: string; controller: string | null };
    const [selection, setSelection] = useState<Selection>();
    const [message, setMessage] = useState("");
    const [failure, setFailure] = useState<{ text: string; batch?: string }>();
    const [historyBatch, setHistoryBatch] = useState<string>();
    const [historyPage, setHistoryPage] = useState<{ number: number; thread: string; binding: SessionBinding;
      batch?: string; rows: TeamworkActivityRow[];
      delegationRows?: DelegationActivityRow[]; controller?: string | null;
      more: boolean; coverage: "complete" | "partial" | "unavailable" }>();
    const [readingHistory, setReadingHistory] = useState(false);
    const historyRequest = useRef(0);
    const [opening, setOpening] = useState<string>();
    const list = useRef<ScrollViewHandle>(null);
    const listOffset = useRef(0);
    const rowRefs = useRef(new Map<string, View>());
    const restoredPosition = useRef(false);
    const liveness = useRef(true);
    const pressing = useRef(false);
    const page = historyPage && historyPage.binding === entry && historyPage.thread === entry?.runtimeId &&
      historyPage.batch === historyBatch &&
      (kind !== "delegation" || historyPage.controller === delegation?.controller) ? historyPage : undefined;
    const displayedDelegation = delegation && page?.delegationRows
      ? { ...delegation, rows: page.delegationRows } : delegation;
    const selected = selectedDelegationRow(displayedDelegation, selection);
    const toast = useToast();
    const { height } = useWindowDimensions();
    const grid = useMetricGrid(theme);
    const panelHeight = layout.compact ? Math.min(580, Math.floor(height * 0.65)) : Math.min(440, Math.floor(height * 0.65));
    const liveCoverage = activityCoverage(kind, current?.value);
    const liveVerified = online && !current?.stale && liveCoverage === "complete";
    const remembered = !liveVerified ? lastVerifiedActivity(kind, current?.lastVerified) : undefined;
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
      historyRequest.current++;
      setReadingHistory(false);
      setOpening(undefined);
      listOffset.current = 0;
    }, [observer, props.historyPage, props.position]);
    useEffect(() => {
      if (kind === "delegation" && props.historyPage && entry?.runtimeId) void showHistoryPage(1);
    }, [observer, props.historyPage, entry, kind]);
    useEffect(() => {
      if (close && !history && liveVerified && current?.value &&
          !collaborationPill(kind, current.value, false, true)) close(false);
    }, [close, current?.value, history, kind, liveVerified]);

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
      if (evidence || !row.conversation || !observer || !listVerified) {
        setSelection({ key: dKey(row), controller: delegation?.controller ?? null });
        return;
      }
      pressing.current = true;
      setOpening(dKey(row));
      try {
        const checked = await client.rpc(collaborationRpc, {
          agentId: props.agentId, workspaceId: props.workspaceId, kind: "delegation", fresh: true,
          ...(history ? { historyPage: page?.number ?? 1 } : {}),
        });
        if (!liveness.current || getEntry(props.agentId) !== entry) return;
        const verified = checked.delegation;
        const latest = verified.controller === delegation?.controller
          ? verified.rows.find(item => dKey(item) === dKey(row)) : undefined;
        if (checked.thread !== entry?.runtimeId || verified.coverage !== "complete" ||
            !verified.controller || !latest?.conversation ||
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

    const titleStyle = { color: colors.foreground, fontSize: theme.fontSize?.base ?? 15 };
    const statusTextStyle = { ...titleStyle, color: colors.foregroundMuted };
    const itemHeight = layout.compact ? 44 : 32;
    const rowStyle = { minHeight: itemHeight, paddingHorizontal: 8, paddingVertical: layout.compact ? 8 : 4,
      flexDirection: "row" as const, alignItems: "center" as const, gap: 8, borderRadius: 6 };
    const action = (label: string, onPress: () => void, icon?: string) =>
      <TrackButton label={label} onPress={onPress} highlight={colors.surface2}
        style={{ minWidth: itemHeight, minHeight: itemHeight, paddingHorizontal: 8, justifyContent: "center", alignItems: "center", borderRadius: 6 }}>
        {icon ? <Icon name={icon} size={pillIconSize} color={colors.foregroundMuted} /> : <Text style={statusTextStyle}>{label}</Text>}
      </TrackButton>;

    async function showHistoryPage(number: number, batch = historyBatch) {
      if (number < 1 || readingHistory || !online || !entry?.runtimeId) return;
      if (kind === "teamwork" && number === 1 && !batch) { setHistoryPage(undefined); return; }
      setReadingHistory(true);
      const request = ++historyRequest.current;
      try {
        const result = await client.rpc(collaborationRpc, {
          agentId: props.agentId, workspaceId: props.workspaceId, kind, historyPage: number,
          ...(kind === "teamwork" && batch ? { historyBatch: batch } : {}),
        });
        if (!liveness.current || historyRequest.current !== request || getEntry(props.agentId) !== entry) return;
        if (kind === "delegation") {
          if (result.thread !== entry.runtimeId || result.delegation.controller !== delegation?.controller ||
              observer?.get().value?.delegation.controller !== delegation?.controller ||
              result.delegation.rows.some(row => !dDone(row))) {
            setMessage("暂时无法读取这一页历史。");
            return;
          }
          setMessage("");
          setHistoryPage({ number, thread: result.thread, binding: entry, rows: [],
            delegationRows: result.delegation.rows, controller: result.delegation.controller,
            more: result.delegation.more, coverage: result.delegation.coverage });
          list.current?.scrollTo({ y: 0, animated: false });
          return;
        }
        if (result.thread !== entry.runtimeId || !result.teamwork.history ||
            batch && result.teamwork.history.some(row => tBatch(row) !== batch)) {
          setMessage("暂时无法读取这一页历史。");
          return;
        }
        setMessage("");
        setHistoryPage({ number, thread: result.thread, binding: entry, batch, rows: result.teamwork.history,
          more: result.teamwork.historyMore === true, coverage: result.teamwork.historyCoverage ?? "unavailable" });
        list.current?.scrollTo({ y: 0, animated: false });
      } catch {
        if (liveness.current && historyRequest.current === request && getEntry(props.agentId) === entry)
          setMessage("暂时无法读取这一页历史。");
      } finally {
        if (liveness.current && historyRequest.current === request) setReadingHistory(false);
      }
    }

    const dRows = (history ? displayedDelegation?.rows : delegation?.rows) ?? [];
    const tRows = (history ? page?.rows ?? (historyBatch ? [] : team?.history ?? team?.rows) : team?.rows) ?? [];
    const historyAction = historyLabel(kind, current?.value, history);
    const switchList = historyAction && <TrackButton label={historyAction} testID="activity-switch"
      highlight={colors.surface2} onPress={() => {
        historyRequest.current++;
        setReadingHistory(false);
        setMessage("");
        setHistoryPage(undefined);
        setHistoryBatch(undefined);
        setHistory(!history);
        if (!history && kind === "delegation") void showHistoryPage(1);
        list.current?.scrollTo({ y: 0, animated: false });
      }} style={rowStyle}>
      <Icon name={history ? "ArrowLeft" : "History"} size={14} color={colors.foregroundMuted} />
      <Text style={titleStyle}>{historyAction}</Text>
    </TrackButton>;
    const dVisible = dRows.filter(row => history ? dDone(row) : !dDone(row));
    const tVisible = teamworkPanelRows(tRows, history).filter(row => !history || !historyBatch || tBatch(row) === historyBatch);
    const tTitles = teamworkDisplayTitles(tVisible);
    const visibleCount = kind === "delegation" ? dVisible.length : tVisible.length;
    const coverage = history ? kind === "teamwork"
      ? (page || historyBatch ? page?.coverage : team?.historyCoverage)
      : page?.coverage ?? delegation?.historyCoverage ?? liveCoverage : liveCoverage;
    const omitted = kind === "delegation" ? !history && delegation?.more : !history && team?.more &&
      Boolean(team.rows.every(row => !teamworkStages[row.state].terminal));
    const listVerified = online && !current?.stale && coverage === "complete";
    const verifiedEmpty = !message && !readingHistory && !omitted && visibleCount === 0 && online &&
      !current?.stale && !current?.refreshing && coverage === "complete";
    const canRetry = online && observer && !current?.refreshing && !readingHistory &&
      (message || !verifiedEmpty && !visibleCount);
    const incomplete = !online || current?.stale || coverage !== "complete";
    const status = !verifiedEmpty && incomplete ? !online ? "状态不可用" :
      readingHistory || !current?.value && current?.refreshing ? "正在核对中" :
        !coverage || coverage === "unavailable" ? "状态不可用" : "核对未完成" : undefined;
    const divider = (index: number, length: number) => index + 1 < length
      ? { borderBottomWidth: 1, borderBottomColor: colors.border } : undefined;
    const rowTitleStyle = { ...titleStyle, minWidth: 0, overflowWrap: "anywhere" } as const;
    const timingStyle = { ...pillLabelStyle(theme), textAlign: "right" as const };
    const now = Date.now();
    const timing = (value: ReturnType<typeof executionText>) =>
      <Text style={timingStyle}>{value.text}</Text>;
    const lineStyle = { flex: 1, minWidth: 0, gap: grid.narrow ? 2 : 8,
      flexDirection: grid.narrow ? "column" as const : "row" as const };
    const reserveAction = dVisible.some(row => row.conversation && delegation?.controller && listVerified);

    return <View onLayout={grid.onLayout} style={{ height: selection ? panelHeight : undefined, maxHeight: panelHeight, minWidth: 0, minHeight: 0, flexShrink: 1 }}>
      {selection && <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 4, borderBottomWidth: 1, borderColor: colors.border }}>
        {action("返回列表", back, "ArrowLeft")}
        <ClippedText accessibilityRole="header" style={{ ...titleStyle, flex: 1, minWidth: 0 }}>
          {selected?.title ?? "协作者会话"}
        </ClippedText>
      </View>}
      {!selection && history && <View style={{ flexShrink: 0, paddingHorizontal: 4, borderBottomWidth: 1, borderColor: colors.border }}>
        {switchList}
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
            <StatusMark mark="failed" colors={colors} fresh={online && !current?.stale} />
            <Text accessibilityLiveRegion="polite" style={[statusTextStyle, { flex: 1 }]}>{failure.text}</Text>
          </View>
          {action("查看失败记录", () => {
            historyRequest.current++;
            setHistoryPage(undefined); setHistoryBatch(failure.batch); setHistory(true); setFailure(undefined);
            if (failure.batch) void showHistoryPage(1, failure.batch);
          })}
        </View>}
        {!!(message || status || canRetry) && <View style={rowStyle}>
          {!!(message || status) && <Text accessibilityLiveRegion="polite" style={{ ...statusTextStyle, flex: 1 }}>
            {message || status}</Text>}
          {canRetry && action("刷新", () => {
            setMessage("");
            if (history && (kind === "delegation" || page || historyBatch)) void showHistoryPage(page?.number ?? 1);
            else void observer.refresh();
          }, "RefreshCw")}
        </View>}
        {remembered && <View style={{ paddingHorizontal: 8, paddingVertical: 4, gap: 2 }}>
          <Text style={statusTextStyle}>最近核对：{new Date(remembered.at).toLocaleString()}</Text>
          <Text style={statusTextStyle}>{remembered.text}</Text>
        </View>}
        {verifiedEmpty && <Text style={[statusTextStyle, { padding: 8 }]}>
          {history ? "没有已结束的记录" : "没有未结活动"}
        </Text>}
        {kind === "delegation" ? dVisible.map((row, index) => {
          const key = dKey(row);
          const status = delegationStages[row.stage];
          const canOpenChat = Boolean(row.conversation && delegation?.controller && listVerified);
          const time = executionText(row.execution, now);
          const details = `${status.label}${row.archived ? "，会话已归档" : ""}，${time.description}`;
          return <View key={key} style={[{ flexDirection: "row", alignItems: "center" }, divider(index, dVisible.length)]}>
            <TrackButton rowRef={element => { if (element) rowRefs.current.set(key, element); else rowRefs.current.delete(key); }}
              label={[row.title, row.packageId && `工作包 ${row.packageId}，尝试 ${row.attempt}`, details,
                canOpenChat ? "打开会话" : "查看工作包证据"].filter(Boolean).join("，")}
              onPress={() => { void open(row, !canOpenChat); }} testID="delegation-activity-row" busy={opening === key}
              highlight={colors.surface2} style={[rowStyle, { flex: 1 }]}>
              <StatusMark mark={status.mark} colors={colors} fresh={listVerified} active={listVerified && !history && !selection} />
              <View style={lineStyle}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={rowTitleStyle}>{row.title}</Text>
                  {row.packageId && <Text style={[rowTitleStyle, statusTextStyle]}>工作包 {row.packageId} · {row.attempt?.slice(0, 8)}</Text>}
                  {row.archived && <Text style={statusTextStyle}>会话已归档</Text>}
                </View>
                {timing(time)}
              </View>
            </TrackButton>
            {canOpenChat ? action(`查看${row.title}的工作包证据`, () => { void open(row, true); }, "FileText")
              : reserveAction && <View style={{ width: itemHeight }} />}
          </View>;
        }) : tVisible.map((row, index) => {
          const { lifecycle, details, status } = teamworkRowText(row);
          const time = executionText(row.execution, now);
          const { title, ordinal, detail } = tTitles.get(row)!;
          const description = `${detail}，${status}，${time.description}`;
          const copyId = row.codexSessionId;
          const note = row.state === "settled_failed" && lifecycle !== teamworkStages[row.state].label ? status : details;
          const titleText = <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={rowTitleStyle}>{title}{ordinal ? ` #${ordinal}` : ""}</Text>
            {!!note && <Text style={[rowTitleStyle, { color: colors.foregroundMuted }]}>{note}</Text>}
          </View>;
          const canCopy = online && !current?.stale && coverage === "complete" && !readingHistory;
          return <View key={tKey(row)} testID="teamwork-activity-row" style={[rowStyle, divider(index, tVisible.length)]}>
            <StatusMark mark={teamworkStages[row.state].mark} colors={colors} fresh={liveVerified} active={liveVerified && !history} />
            {copyId && entry && canCopy ? <TrackButton testID="teamwork-copy-session-id"
              label={`${description}，复制 Codex 会话 ID`} highlight={colors.surface2} style={lineStyle}
              onPress={() => {
                const matching = history ? page?.rows ?? observer?.get().value?.teamwork.history :
                  observer?.get().value?.teamwork.rows;
                if (getEntry(props.agentId) !== entry || observer?.get().stale ||
                    activityCoverage("teamwork", observer?.get().value) !== "complete" ||
                    !matching?.some(latest => tKey(latest) === tKey(row) &&
                      latest.attempt === row.attempt && latest.codexSessionId === copyId)) {
                  toast.error("当前会话已不可用"); return;
                }
                void copyText(copyId).then(() => toast.show("已复制会话 ID"), () => toast.error("无法复制会话 ID"));
              }}>{titleText}{timing(time)}</TrackButton>
              : <View style={lineStyle} accessible accessibilityLabel={description}>
                  {titleText}{timing(time)}
                </View>}
          </View>;
        })}
        {omitted && <Text style={statusTextStyle}>只显示前 128 条记录，仍有其他记录未显示。</Text>}
        {!history && switchList}
        {history && (page || (kind === "teamwork" ? !historyBatch && team?.historyMore : delegation?.historyMore)) &&
          <View style={[rowStyle, { justifyContent: "space-between" }]}>
            {page && page.number > 1 && !readingHistory && action("上一页", () => { void showHistoryPage(page.number - 1); })}
            <Text accessibilityLiveRegion="polite" style={statusTextStyle}>
              {readingHistory ? "正在读取历史…" : `第 ${page?.number ?? 1} 页`}
            </Text>
            {(page?.more ?? (kind === "teamwork" ? !historyBatch && team?.historyMore : delegation?.historyMore)) &&
              !readingHistory && action("下一页", () => { void showHistoryPage((page?.number ?? 1) + 1); })}
          </View>}
      </ScrollView>
      {selection && <View style={{ flex: 1, minHeight: 0 }}>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
            {selected && <Text style={statusTextStyle}>{delegationStages[selected.stage].label} · {executionText(selected.execution, now).description}</Text>}
            {selected && <Text selectable style={statusTextStyle}>任务记录：{selected.evidence}</Text>}
            {selected?.packageId && <Text selectable style={statusTextStyle}>工作包：{selected.packageId}</Text>}
            {selected?.review?.headCommit && <Text selectable style={statusTextStyle}>提交：{selected.review.headCommit}</Text>}
            {selected?.review && <Text style={statusTextStyle}>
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
      client.addScreen({ id, title, Component: props => {
        const offset = Number(props.params.offset);
        const position = props.params.row && Number.isFinite(offset) && offset >= 0
          ? { row: props.params.row, offset } : undefined;
        return <Panel {...props} kind={kind} historyPage position={position}
          agentId={props.params.agentId ?? ""} workspaceId={props.params.workspaceId ?? ""} />;
      } }),
      client.addCommandCenterItem({ id, context: "agent", title, icon: collaborationIcons[kind],
        onSelect: ({ agent, workspace, openScreen }) => openScreen({ screenId: id, params: {
          agentId: agent.id, workspaceId: workspace.id,
        } }) }),
    ];
  });
  const dispose = typeof client.addComposerPillItem === "function" ? namesByKind.map(kind =>
    client.addComposerPillItem({
      id: kind === "delegation" ? "delegation-activity" : "teamwork-activity",
      title: panelNames[kind],
      Component: props => {
        const returnPosition = useRef<ActivityPosition | undefined>(undefined);
        // Paseo mounts this contribution for visible agent tabs, including compact overlays.
        const { observer, current, online, entry } = useReading(props, kind);
        const toast = useToast();
        useEffect(() => {
          const view = current?.value?.teamwork;
          if (kind !== "teamwork" || !observer || !online || current?.stale ||
              !view || view.historyCoverage !== "complete") return;
          const rows = view.history ?? view.rows;
          const previous = seenFailures.get(observer);
          const state = previous ?? { since: view.scanStartedAt ?? view.observedAt, seen: new Set<string>() };
          const failures = newTeamworkFailures(rows, state.since, true, state.seen);
          seenFailures.set(observer, state);
          const added = previous ? failures : view.scanStartedAt === undefined ? [] :
            failures.filter(row => row.endedAt !== undefined);
          if (added.length) {
            const rowText = teamworkRowText(added[0], rows);
            const text = added.length === 1
              ? `${rowText.title}：${rowText.status}`
              : `${added.length} 项工作结算失败`;
            const notifyPanel = activePanels.get(observer);
            const batch = added.every(row => tBatch(row) === tBatch(added[0])) ? tBatch(added[0]) : undefined;
            if (notifyPanel) notifyPanel({ text, batch }); else toast.error(text);
          }
        }, [current, kind, observer, online, toast]);
        const { colors } = props.theme;
        const presentation = collaborationPill(kind, current?.value, Boolean(current?.stale), online,
          current?.hadActivity, current?.lastVerified);
        if (!entry?.runtimeId) return null;
        const { parts, uncertain } = presentation ?? { parts: [], uncertain: false };
        const fresh = online && !uncertain;
        const label = [names[kind], ...parts.map(part => `${part.label} ${part.count}`),
          uncertain ? parts.length ? "上次读数，状态未完整核对" :
            current?.refreshing && online ? "正在更新状态" : "状态未完整核对" : ""].filter(Boolean).join("，");
        return <Capsule item={props} testID={`${kind}-pill`} label={label} hidden={!presentation}
          panelTitle={panelNames[kind]} panelWidth={420}
          restore={canRestoreActivity && kind === "delegation" ? open =>
            <RestoreActivity entry={entry} open={position => {
              if (!presentation) {
                props.openScreen({ screenId: "delegation-history", params: {
                  agentId: props.agentId, workspaceId: props.workspaceId, row: position.row, offset: String(position.offset),
                } });
                return;
              }
              returnPosition.current = position;
              open();
            }} /> : undefined}
          content={frame => {
            const position = returnPosition.current;
            return <Panel {...frame} close={frame.close} agentId={props.agentId} workspaceId={props.workspaceId}
            kind={kind} position={position} />;
          }}
          onPress={() => { returnPosition.current = undefined; }}
          parts={[
            { icon: <Icon icon={collaborationIcons[kind]} size={pillIconSize} color={colors.foregroundMuted} /> },
            ...parts.map(part => ({
              icon: <StatusMark mark={part.mark} colors={colors} fresh={fresh} active={!!presentation} />,
              color: statusColor(part.mark, colors, fresh),
              text: part.count > 999 ? "999+" : String(part.count),
            })),
            ...(uncertain && parts.length ? [{ icon: <Icon name="History" size={14} color={colors.foregroundMuted} /> }] : []),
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
      const binding = sessionBindingKey(entry);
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
