type Anchor = { x: number; y: number; width: number; height: number };

export function placePillPanel(anchor: Anchor, surfaceWidth: number, surfaceHeight: number, contentWidth = 360) {
  const edge = 8;
  const width = Math.max(0, Math.min(contentWidth, 360, surfaceWidth - 2 * edge));
  const center = anchor.x + anchor.width / 2;
  const left = Math.max(edge, Math.min(center - width / 2, surfaceWidth - width - edge));
  const spaceAbove = anchor.y - 2 * edge;
  const spaceBelow = surfaceHeight - anchor.y - anchor.height - 2 * edge;
  const above = spaceAbove >= Math.min(220, spaceBelow);
  return {
    left, width, maxHeight: Math.max(0, Math.min(440, above ? spaceAbove : spaceBelow)),
    ...(above ? { bottom: surfaceHeight - anchor.y + edge } : { top: anchor.y + anchor.height + edge }),
  };
}
