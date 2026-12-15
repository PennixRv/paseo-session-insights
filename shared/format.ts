import type { Metric, MetricId } from "./metrics.ts";

export const stateLabels: Record<Metric["state"], string> = {
  loading: "正在读取", waiting: "等待记录", "no-records": "暂无记录", unsupported: "来源未接入",
  unlinked: "会话尚未关联", forbidden: "无法访问", error: "暂时读取失败", "rate-limited": "来源限流",
  ready: "", partial: "部分覆盖", stale: "上次读数",
};

const accountDate = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit" });
const accountClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const tokenMillions = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatAccountTime(value: number | string | null | undefined): string {
  if (value == null) return "—";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(5).replace("-", "/");
  const time = new Date(typeof value === "number" ? value * 1000 : value);
  if (!Number.isFinite(time.getTime())) return "—";
  return `${accountDate.format(time)} ${accountClock.format(time)}`;
}

function compact(value: number): string {
  if (value < 1000) return String(value);
  if (value < 10000) return `${Number((value / 1000).toFixed(1))}k`;
  return value.toExponential(0).replace("e+", "e");
}

export function formatMetric(id: MetricId, metric: Metric, summary = false): string {
  if (!("value" in metric)) return "—";
  const value = metric.value;
  if (Array.isArray(value)) {
    if (summary && value.length > 1) return "多币种";
    return value.map(({ amount, currency }) => {
      let shown = Number(amount) > 0 && Number(amount) < 0.01
        ? summary ? "<0.01" : amount
        : summary ? Number(amount).toFixed(2) : `${amount.split(".")[0]}.${(amount.split(".")[1] ?? "").padEnd(2, "0")}`;
      const abbreviated = summary && shown.length > 7 && !shown.startsWith("<");
      if (abbreviated) shown = Number(amount).toExponential(1);
      // CCHP ledger credits are denominated in USD; keep their wire unit unchanged.
      if (currency === "USD" || currency === "CRED") return shown === "<0.01" ? "<$0.01" : `$${shown}`;
      return abbreviated ? `${shown}${currency}` : `${shown} ${currency}`;
    }).join(" · ");
  }
  if (id === "input" || id === "output" || id === "cachedInput") {
    const millions = value / 1e6;
    if (value > 0 && millions < 0.005) return summary ? "<0.01M" : `${value.toLocaleString("en-US")} tokens`;
    return `${tokenMillions.format(millions)}M`;
  }
  if (id === "cache") {
    if (value > 0 && value < 0.005) return "<0.01%";
    if (value < 100 && value >= 99.995) return ">99.99%";
    return `${summary ? Number(value.toFixed(2)) : value.toFixed(2)}%`;
  }
  if (id === "ttft") return value < 1 ? value === 0 ? "0ms" : "<1ms" : value < 1000 ? `${Math.round(value)}ms` : `${Number((value / 1000).toFixed(1))}s`;
  if (id === "tps") {
    const rate = value > 0 && value < 0.01 ? "<0.01" : String(Number(value.toPrecision(3)));
    return `${rate} tok/s`;
  }
  return summary ? compact(value) : String(value);
}
