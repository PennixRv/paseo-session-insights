import type { AccountSnapshot } from "../shared/account.ts";
import { formatMetric } from "../shared/format.ts";
import { labels, type Snapshot } from "../shared/metrics.ts";

export function pillLabel(account: AccountSnapshot | undefined, { metrics }: Snapshot) {
  const parts: [label: string, description: string][] = [];
  const window = account?.state === "enabled" && account.quota.state === "ready" ? account.quota.data?.window : undefined;
  if (window) {
    const percent = `${Number(window.used.toFixed(2))}%`;
    parts.push([percent, `七日额度已用 ${percent}`]);
  }
  for (const id of ["ttft", "tps"] as const) {
    const reading = metrics[id];
    if (reading.state !== "ready" && reading.state !== "partial") continue;
    const value = formatMetric(id, reading, true);
    parts.push([id === "tps" ? value.replace(/ tok\/s$/, "tps") : value, `${labels[id]} ${value}`]);
  }
  return {
    label: parts.map(([value]) => value).join("/") || "指标",
    title: ["会话指标", ...parts.map(([, description]) => description)].join("，"),
  };
}
