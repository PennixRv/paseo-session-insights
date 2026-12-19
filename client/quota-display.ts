export function quotaTone(used: number | undefined, fresh: boolean) {
  return used === undefined || !fresh ? "foregroundMuted"
    : used >= 90 ? "statusDanger" : used >= 75 ? "statusWarning" : "statusSuccess";
}

export function quotaPercent(used: number) {
  const rounded = Number(used.toFixed(2));
  const boundary = used < 75 ? 75 : used < 90 ? 90 : used < 100 ? 100 : Infinity;
  return `${rounded >= boundary ? boundary - 0.01 : rounded}%`;
}

export const quotaStatusLabel = "额度状态";
export const quotaStatus = (used?: number) => used === undefined ? "" : `${quotaPercent(used)} 已用`;

export function quotaSegments(used: number) {
  return Array.from({ length: 7 }, (_, index) => Math.max(0, Math.min(100, used * 7 - index * 100)));
}

const quotaWeekMs = 7 * 24 * 60 * 60 * 1000;

export function quotaTimePercent(resetAt: number, now: number) {
  return Math.max(0, Math.min(100, (now - (resetAt * 1000 - quotaWeekMs)) / quotaWeekMs * 100));
}

export function quotaIcon(used: number | undefined, trackColor = "currentColor") {
  const circle = 'cx="12" cy="12" r="8.6"';
  const circumference = 2 * Math.PI * 8.6;
  const track = `<circle ${circle} stroke="${trackColor}" ${used === undefined
    ? 'stroke-opacity=".48" stroke-dasharray="2 2"' : 'stroke-opacity=".24"'}/>`;
  const fill = used === undefined || used === 0 ? "" : used === 100 ? `<circle ${circle}/>` :
    `<circle ${circle} stroke-dasharray="${circumference * used / 100} ${circumference}" transform="rotate(-90 12 12)"/>`;
  return { svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8">${track}${fill}</svg>` };
}
