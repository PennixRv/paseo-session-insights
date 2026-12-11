import { formatMetric } from "../shared/format.ts";
import { labels, type Snapshot } from "../shared/metrics.ts";

export function pillLabel({ metrics }: Snapshot) {
  const parts: [label: string, description: string][] = [];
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
