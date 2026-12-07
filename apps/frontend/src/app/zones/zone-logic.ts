import type { Zone } from '@pixelboard/shared';

/** pravougaonik u pikselima platna, uključive koordinate */
export interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** pravougaonik od dve tačke prevlačenja (bilo kog smera), odsečen na platno */
export function rectFromPoints(
  a: { x: number; y: number },
  b: { x: number; y: number },
  width: number,
  height: number,
): Rect {
  const clampX = (v: number) => Math.min(width - 1, Math.max(0, v));
  const clampY = (v: number) => Math.min(height - 1, Math.max(0, v));
  return {
    x1: clampX(Math.min(a.x, b.x)),
    y1: clampY(Math.min(a.y, b.y)),
    x2: clampX(Math.max(a.x, b.x)),
    y2: clampY(Math.max(a.y, b.y)),
  };
}

export function rectWidth(r: Rect): number {
  return r.x2 - r.x1 + 1;
}

export function rectHeight(r: Rect): number {
  return r.y2 - r.y1 + 1;
}

export function rectArea(r: Rect): number {
  return rectWidth(r) * rectHeight(r);
}

/** dva pravougaonika se preklapaju ako se preklapaju i po x i po y (ista provera kao u Lua) */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2;
}

/** aktivna zona koja sadrži piksel, ili undefined */
export function zoneAt(
  zones: readonly Zone[],
  x: number,
  y: number,
  now: number,
): Zone | undefined {
  return zones.find((z) => z.expiresAt > now && x >= z.x1 && x <= z.x2 && y >= z.y1 && y <= z.y2);
}

/** preostalo vreme zone u ms (najmanje 0) */
export function remainingMs(expiresAt: number, now: number): number {
  return Math.max(0, expiresAt - now);
}

/** "m:ss", zaokruženo naviše na sekundu (0:01 dok ne istekne) */
export function formatRemaining(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
