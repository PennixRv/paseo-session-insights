import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { Target } from "../shared/metrics.ts";

export type SessionBinding = Target & { serverId: string; runtimeId: string | null; root?: string | null };

export function sessionBindingKey(binding: SessionBinding): string {
  return JSON.stringify([binding.serverId, binding.workspaceId, binding.agentId, binding.runtimeId, binding.root ?? null]);
}

export function sameTarget(binding: SessionBinding, serverId: string, target: Target): boolean {
  return binding.serverId === serverId && binding.agentId === target.agentId && binding.workspaceId === target.workspaceId;
}

export async function copyFocusedSessionId(
  shown: SessionBinding,
  current: () => SessionBinding | undefined,
  copy: (id: string) => Promise<void>,
) {
  // Recheck at the press, before entering the clipboard API with the user gesture.
  if (!shown.runtimeId || current() !== shown) return "unavailable";
  try {
    await copy(shown.runtimeId);
    return "copied";
  } catch {
    return "denied";
  }
}

export function findFocusedAgent(composers: PluginClientContext["composers"], ids: Iterable<string>): string | null {
  const [focused] = composers({ focused: true });
  if (!focused) return null;
  // shortcut: Paseo 0.17.2–0.17.3 reuse handles within this API. Use a direct focused Agent ID when available.
  let match: string | null = null;
  for (const agentId of ids) {
    if (composers({ agentId })[0] !== focused) continue;
    if (match !== null) return null;
    match = agentId;
  }
  return match;
}
