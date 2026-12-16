import { formatMetric } from "../shared/format.ts";
import { labels, type Metric } from "../shared/metrics.ts";
import { quotaPercent } from "./quota-display.ts";

const readingSeparator = "·";
const rateUnit = " tok/s";

export function pillReadingText({ ttft, tps }: { ttft?: string; tps?: string }, used?: number) {
  const quota = used === undefined ? undefined : quotaPercent(used);
  return [quota, ttft, tps?.replace(rateUnit, "tok/s")].filter(Boolean).join(readingSeparator);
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
    if (!reading || !("value" in reading)) continue;
    const value = formatMetric(id, reading, true);
    readings[id] = compactReading(id, value);
    descriptions.push(`${labels[id]} ${value}${reading.state === "stale" ? "（上次读数）" : ""}`);
  }
  return {
    ...readings,
    title: descriptions.join("，"),
  };
}
