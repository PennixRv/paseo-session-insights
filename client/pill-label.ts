import { formatMetric } from "../shared/format.ts";
import { labels, type Metric } from "../shared/metrics.ts";

const readingSeparator = "\u2009|\u2009";
const rateUnit = " tok/s";
export const readingWidth = ["888ms", `88.8${rateUnit}`].join(readingSeparator);

export function pillReadingText({ ttft, tps }: { ttft?: string; tps?: string }, prompt = false) {
  return prompt && ttft === undefined && tps === undefined ? "指标" :
    [ttft ?? "—", tps ?? "—"].join(readingSeparator);
}

function compactReading(id: "ttft" | "tps", value: string) {
  if (id === "ttft") {
    if (value === "1000ms") return "1s";
    const seconds = value.endsWith("ms") ? 0 : Number(value.slice(0, -1));
    if (seconds > 1000) return "≥1ks";
    if (seconds >= 999.5) return "1ks";
    if (seconds >= 100) return `${Math.round(seconds)}s`;
    return value;
  }
  const rate = value.slice(0, -rateUnit.length);
  if (rate === "<0.01") return `<.01${rateUnit}`;
  const speed = Number(rate);
  if (speed < 1) return `${Number(speed.toFixed(2))}${rateUnit}`;
  if (speed > 1000) return `≥1k${rateUnit}`;
  return rate === "1000" ? `1k${rateUnit}` : value;
}

export function pillLabel(performance?: { ttft?: Metric; tps?: Metric }) {
  const readings: { ttft?: string; tps?: string } = {};
  const descriptions = ["会话指标"];
  for (const id of ["ttft", "tps"] as const) {
    const reading = performance?.[id];
    if (reading?.state !== "ready" && reading?.state !== "partial") continue;
    const value = formatMetric(id, reading, true);
    readings[id] = compactReading(id, value);
    descriptions.push(`${labels[id]} ${value}`);
  }
  return {
    ...readings,
    title: descriptions.join("，"),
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
