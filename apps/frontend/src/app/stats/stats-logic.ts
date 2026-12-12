import type { ActivityResponse, ColorUsageResponse } from '@pixelboard/shared';

export function topColors(
  uses: ColorUsageResponse['uses'],
  n: number,
): { color: number; uses: number }[] {
  return uses
    .map((count, color) => ({ color, uses: count }))
    .filter((c) => c.uses > 0)
    .sort((a, b) => b.uses - a.uses)
    .slice(0, n);
}

export function barHeights(activity: ActivityResponse['hours'], maxPx: number): number[] {
  const max = Math.max(0, ...activity.map((h) => h.moves));
  return activity.map((h) => (h.moves > 0 ? Math.max(1, Math.round((h.moves / max) * maxPx)) : 0));
}
