import { formatMetric } from "../shared/format.ts";
import { labels, type Metric } from "../shared/metrics.ts";

export function pillLabel(performance?: { ttft?: Metric; tps?: Metric }, summary = false) {
  const parts: [label: string, description: string][] = [];
  for (const id of ["ttft", "tps"] as const) {
    const reading = performance?.[id];
    if (reading?.state !== "ready" && reading?.state !== "partial") continue;
    const value = formatMetric(id, reading, true);
    parts.push([id === "tps" ? value.replace(/ tok\/s$/, "tps") : value, `${labels[id]} ${value}`]);
  }
  return {
    label: parts.map(([value]) => value).join(" | ") || (summary ? "指标" : ""),
    title: ["会话指标", ...parts.map(([, description]) => description)].join("，"),
  };
}

export function quotaIcon(used: number | undefined) {
  const circumference = 2 * Math.PI * 6;
  const track = used === undefined ? '<circle cx="8" cy="8" r="6" stroke-opacity="0.55" stroke-dasharray="2 2"/>' :
    '<circle cx="8" cy="8" r="6" stroke-opacity="0.24"/>';
  const fill = used === undefined || used === 0 ? "" : used === 100 ? '<circle cx="8" cy="8" r="6"/>' :
    `<circle cx="8" cy="8" r="6" stroke-dasharray="${circumference * used / 100} ${circumference}" transform="rotate(-90 8 8)"/>`;
  return { svg: `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">${track}${fill}</svg>` };
}
