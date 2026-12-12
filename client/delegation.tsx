import type { PluginButtonContentProps, PluginClientContext, PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import { delegationArchive, delegationRead, type DelegationRow } from "../shared/delegation.ts";

const labels: Record<DelegationRow["stage"], string> = {
  preparing: "准备中", pending: "等待接收", running: "执行中", blocked: "遇到阻塞",
  candidate: "待验收", integrated: "已集成", retained: "已保全",
};

export function installDelegation(client: PluginClientContext) {
  const registrations = new Map<string, { update: () => Promise<void>; remove: () => void }>();
  const read = (workspaceId: string, agentId: string) => client.rpc(delegationRead, { workspaceId, agentId });
  function Rows({ props, workspaceId, agentId, selected, details }: {
    props: PluginButtonContentProps | PluginScreenProps; workspaceId: string; agentId: string;
    selected?: string; details?: (task: string) => void;
  }) {
    const colors = props.theme.colors;
    const [rows, setRows] = useState<DelegationRow[]>([]);
    const [status, setStatus] = useState("正在读取…");
    const [confirm, setConfirm] = useState<Pick<DelegationRow, "task" | "attempt">>();
    const [busy, setBusy] = useState(false);
    const [refresh, setRefresh] = useState(0);
    useEffect(() => {
      let stale = false;
      void read(workspaceId, agentId).then(reply => {
        if (stale) return;
        setRows(reply.rows);
        setConfirm(previous => previous && reply.rows.some(row => row.task === previous.task &&
          row.attempt === previous.attempt && row.archiveable && !row.archived) ? previous : undefined);
        setStatus("");
      }, () => { if (!stale) {
        setConfirm(undefined);
        setStatus("暂无法读取委派，请重试。");
      } });
      return () => { stale = true; };
    }, [workspaceId, agentId, refresh]);
    async function archive(row: DelegationRow) {
      if (!row.attempt || busy || status || confirm?.task !== row.task || confirm.attempt !== row.attempt) return;
      setBusy(true);
      setConfirm(undefined);
      try {
        await client.rpc(delegationArchive, { workspaceId, agentId, task: row.task, attempt: row.attempt });
        setRows(previous => previous.map(item => item.task === row.task && item.attempt === row.attempt ?
          { ...item, archived: true } : item));
        setRefresh(previous => previous + 1);
      } catch {
        setStatus("归档未确认，已保留会话。刷新后可重新核对。");
      } finally { setBusy(false); }
    }
    const action = (label: string, onPress: () => void, disabled = false) =>
      <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
        style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 4 }}>
        <Text style={{ color: disabled ? colors.foregroundMuted : colors.accent, fontSize: 14 }}>{label}</Text>
      </Pressable>;
    const shown = selected ? rows.filter(row => row.task === selected) : rows;
    return <ScrollView style={{ maxHeight: props.layout.compact ? undefined : 400 }}
      contentContainerStyle={{ padding: 16, gap: 6 }}>
      {status ? <Text accessibilityLiveRegion="polite" style={{ color: colors.foreground }}>{status}</Text> : null}
      {!status && shown.length === 0 ? <Text style={{ color: colors.foregroundMuted }}>没有当前委派</Text> : null}
      {shown.map(row => <View key={`${row.task}:${row.attempt}`} style={{ gap: 4, paddingVertical: 8 }}>
        <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 15 }}>{row.title}</Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 14 }}>{labels[row.stage]}{row.archived ? " · 会话已归档" : ""}</Text>
        {details ? action("查看工作包", () => details(row.task)) : <>
          {row.review ? <View style={{ gap: 4, paddingVertical: 6 }}>
            <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 14 }}>交付证据</Text>
            {row.review.headCommit ? <Text selectable style={{ color: colors.foregroundMuted, fontSize: 14 }}>
              提交：{row.review.headCommit}
            </Text> : null}
            <Text style={{ color: colors.foregroundMuted, fontSize: 14 }}>
              {row.review.checks} 项检查记录 · {row.review.limitations} 项限制 · {row.review.remaining} 项未结
            </Text>
          </View> : null}
          <Text selectable style={{ color: colors.foregroundMuted, fontSize: 14 }}>任务记录：{row.evidence}</Text>
          {"navigation" in props && props.navigation && row.agentId && !row.archived
            ? action("打开会话", () => props.navigation?.openAgent({ agentId: row.agentId!, serverId: props.host.id })) : null}
        </>}
        {row.archiveable && !row.archived && (confirm?.task === row.task && confirm.attempt === row.attempt ? <View>
          <Text style={{ color: colors.foreground }}>归档此会话？历史和工作区保留。</Text>
          {action("确认归档", () => { void archive(row); }, busy)}
          {action("取消", () => setConfirm(undefined))}
        </View> : action("归档会话", () => setConfirm({ task: row.task, attempt: row.attempt }), busy || !!status))}
      </View>)}
      {action("刷新", () => setRefresh(value => value + 1), busy)}
    </ScrollView>;
  }

  const screenId = "delegation-package";
  const removeScreen = client.addScreen({
    id: screenId, title: "委派工作包",
    Component: props => <Rows key={`${props.params.workspaceId}:${props.params.agentId}:${props.params.task}`}
      props={props} workspaceId={props.params.workspaceId} agentId={props.params.agentId} selected={props.params.task} />,
  });
  function add(workspaceId: string, agentId: string) {
    if (registrations.has(agentId)) return;
    let alive = true;
    const registration = client.addComposerPill({
      id: "delegation", agentId, workspaceId,
      button: { title: "委派", icon: "GitPullRequest", visible: false, behavior: {
        kind: "popover", Content: props =>
          <Rows props={props} workspaceId={workspaceId} agentId={agentId}
            details={task => {
              props.close();
              client.openScreen({ screenId, params: { workspaceId, agentId, task } });
            }} />,
      } },
    });
    let reading = false;
    const update = async () => {
      const [focused] = client.composers({ focused: true });
      if (!alive || reading || !focused || client.composers({ agentId })[0] !== focused ||
          AppState.currentState === "background" || AppState.currentState === "inactive") return;
      reading = true;
      try {
        const { rows } = await read(workspaceId, agentId);
        const attention = rows.filter(row => row.stage === "candidate" || row.stage === "blocked").length;
        if (alive) registration.update({ visible: rows.length > 0, label: attention ? `委派 · ${attention} 待处理` : `委派 · ${rows.length}` });
      } catch {
        if (alive) registration.update({ label: "委派 · 暂不可读" });
      } finally { reading = false; }
    };
    void update();
    registrations.set(agentId, { update, remove: () => { alive = false; registration.remove(); } });
  }
  // One timer for the installed client, and at most one request per visible
  // controller; the existing agent directory owns registration lifetime.
  const timer = setInterval(() => {
    for (const { update } of registrations.values()) void update();
  }, 5000);
  return {
    add,
    remove(id: string) { registrations.get(id)?.remove(); registrations.delete(id); },
    dispose() {
      clearInterval(timer);
      for (const registration of registrations.values()) registration.remove();
      registrations.clear();
      removeScreen();
    },
  };
}
