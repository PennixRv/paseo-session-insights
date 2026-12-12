import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { delegationProjection, delegationRow } from "../shared/delegation.ts";

const envelope = delegationProjection.extend({ rows: z.array(z.unknown()).max(128) });
const sourceRow = delegationRow.omit({ archiveable: true, archived: true }).extend({ serverId: z.string().optional() });
type AgentHandle = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
type Agent = NonNullable<Awaited<ReturnType<AgentHandle["refresh"]>>>["agent"];
type Agents = { ref(id: string): {
  readonly address: AgentHandle["address"];
  refresh(): Promise<{ agent: Pick<Agent, "id" | "workspaceId" | "labels" | "status" | "archivedAt"> } | null>;
} };

export async function readDelegation(value: unknown, serverId: string, agents: Agents) {
  const { version, rows } = envelope.parse(value);
  const reads = new Map<string, ReturnType<typeof observe>>();
  async function observe(id: string) {
    try {
      const handle = agents.ref(id);
      if (handle.address.serverId !== serverId || handle.address.agentId !== id) return;
      const state = await handle.refresh();
      if (state?.agent.id === id) return state.agent;
    } catch {
      // Unreachable or forbidden targets keep their task evidence but offer no navigation.
    }
  }
  const projected = await Promise.all(rows.map(async raw => {
    const parsed = sourceRow.safeParse(raw);
    if (!parsed.success) return;
    const { serverId: rowServerId, ...row } = parsed.data;
    let pending;
    if (row.attempt && row.agentId && row.workspaceId && (rowServerId === undefined || rowServerId === serverId)) {
      pending = reads.get(row.agentId);
      if (!pending) {
        pending = observe(row.agentId);
        reads.set(row.agentId, pending);
      }
    }
    const agent = await pending;
    // Compare the attempt as well: a reused Agent can keep the same ID and workspace.
    const bound = agent && agent.workspaceId === row.workspaceId && agent.labels?.["trellis.attempt"] === row.attempt;
    const archived = Boolean(bound && agent.archivedAt);
    return { ...row, archiveable: false, archived,
      agentId: bound && !archived && agent.status !== "closed" ? row.agentId : null };
  }));
  return { version, rows: projected.filter(row => row !== undefined) };
}
