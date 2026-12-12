export const HEAT_STOPS: readonly [number, number, number][] = [
  [30, 40, 110],
  [40, 110, 190],
  [215, 85, 110],
  [240, 120, 40],
  [255, 225, 90],
];

export function normalizeHeatmap(cells: readonly number[], max: number): number[] {
  if (max <= 0) return cells.map(() => 0);
  return cells.map((n) => Math.min(1, Math.max(0, n / max)));
}

export function heatColor(t: number): [number, number, number] {
  const v = Math.min(1, Math.max(0, t)) * (HEAT_STOPS.length - 1);
  const i = Math.min(HEAT_STOPS.length - 2, Math.floor(v));
  const f = v - i;
  const [a, b] = [HEAT_STOPS[i], HEAT_STOPS[i + 1]];
  return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * f)) as [number, number, number];
}
