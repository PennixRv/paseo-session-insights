import { defineTranslations, useAgent, useHosts, useWorkspace, type PluginClientContext, type PluginHostProps } from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView } from "@getpaseo/plugin/client/ui";
import { useSyncExternalStore } from "react";
import { Platform, Text, View } from "react-native";
import { accountTitle } from "../shared/account.ts";
import type { Target } from "../shared/metrics.ts";
import { AccountMetrics, useAccount } from "./account.tsx";
import { currentQuota, type AccountView } from "./account-state.ts";
import { pillLabel, quotaIcon } from "./pill-label.ts";
import type { InsightSession } from "./session.ts";
import { SidebarMetrics, useSessionMetrics } from "./sidebar.tsx";

type Entry = Target & { session: InsightSession; runtimeId: string | null };
const title = "会话指标";
const icon = "ChartNoAxesColumnIncreasing";

export function installMobileInsights(
  client: PluginClientContext,
  accountView: AccountView,
  entries: Map<string, Entry>,
  subscribe: (listener: () => void) => () => void,
) {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return null;
  function useEntry({ agentId, workspaceId, host }: Target & PluginHostProps) {
    const agent = useAgent(agentId);
    const entry = useSyncExternalStore(subscribe, () => entries.get(agentId));
    const name = useWorkspace(agent?.workspace ?? "", workspace => workspace.title?.trim() || workspace.name);
    return {
      entry: agent?.hostId === host.id && agent.workspaceId === workspaceId && entry?.workspaceId === workspaceId ? entry : undefined,
      name,
    };
  }

  function Summary(props: PluginHostProps & Target & { refreshAccount?: boolean }) {
    const { entry, name } = useEntry(props);
    const online = useHosts().find(({ serverId }) => serverId === props.host.id)?.status;
    const account = useAccount(accountView, true, props.refreshAccount === true && !!entry &&
      (online === undefined || online === "online"));
    if (!entry) return <Text style={{ color: props.theme.colors.foregroundMuted }}>当前会话已不可用</Text>;
    return <ScrollView contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }}>
      {account?.state !== "disabled" && <View style={{ padding: 8, gap: 5, borderBottomWidth: 1,
        borderColor: props.theme.colors.border }}>
        <Text testID="insights-account-title" accessibilityRole="header"
          style={{ color: props.theme.colors.foreground, fontSize: 15 }}>{accountTitle(account)}</Text>
        <AccountMetrics theme={props.theme} reading={account} />
      </View>}
      <SidebarMetrics {...props} title={name} session={entry.session} codexSessionId={entry.runtimeId} showDetails={false} />
    </ScrollView>;
  }

  if (typeof client.addComposerPillItem === "function" && typeof ComposerPill === "function") {
    // Paseo requires a contribution title; an empty translation omits the sheet header.
    const messages = defineTranslations({ resources: { en: { sheetTitle: "" } } });
    const dispose = client.addComposerPillItem({
      id: "session-insights",
      title: messages.message("sheetTitle"),
      Component: props => {
        const { entry } = useEntry(props);
        return entry ? <LivePill {...props} session={entry.session}
          open={() => props.openPopover(frame => <Summary {...frame} agentId={props.agentId} workspaceId={props.workspaceId} />)} /> : null;
      },
    });

    function LivePill({ session, host, open }: PluginHostProps & { session: InsightSession; open: () => void }) {
      const snapshot = useSessionMetrics(session, host.id);
      const online = useHosts().find(({ serverId }) => serverId === host.id)?.status;
      const connected = online === undefined || online === "online";
      const account = useAccount(accountView, true, connected);
      const used = connected ? currentQuota(account)?.used : undefined;
      const text = connected ? pillLabel(snapshot) : { label: "指标", title };
      const quota = used !== undefined ? `七日额度已用 ${Number(used.toFixed(2))}%` : "七日额度不可用";
      return <ComposerPill icon={quotaIcon(used)} label={text.label} title={`${text.title}，${quota}`} onPress={open} />;
    }

    return { dispose };
  }

  // Older apps expose the imperative pill, but not the mounted trigger component with visible-tab refresh.
  if (typeof client.addComposerPill !== "function") return null;
  const legacy = new Map<string, () => void>();
  return {
    add(target: Target) {
      const { remove } = client.addComposerPill({
        ...target, id: "session-insights",
        button: { title: "指标", icon,
          behavior: { kind: "popover", Content: props => <Summary {...props} {...target} refreshAccount /> } },
      });
      legacy.set(target.agentId, remove);
    },
    remove(agentId: string) {
      legacy.get(agentId)?.();
      legacy.delete(agentId);
    },
    dispose() {
      for (const remove of legacy.values()) remove();
      legacy.clear();
    },
  };
}
