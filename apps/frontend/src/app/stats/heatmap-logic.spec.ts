import { describe, expect, it } from 'vitest';
import { HEAT_STOPS, heatColor, normalizeHeatmap } from './heatmap-logic';
import { niceMax } from './activity-chart/activity-chart';

describe('heatmap', () => {
  it('normalizacija po maksimumu, u [0, 1]', () => {
    expect(normalizeHeatmap([0, 5, 10], 10)).toEqual([0, 0.5, 1]);
    expect(normalizeHeatmap([3, 0], 0)).toEqual([0, 0]);
    expect(normalizeHeatmap([20], 10)).toEqual([1]);
  });

  it('skala ide od hladne (prva tačka) ka toploj (poslednja), sa međuvrednostima', () => {
    expect(heatColor(0)).toEqual(HEAT_STOPS[0]);
    expect(heatColor(1)).toEqual(HEAT_STOPS[HEAT_STOPS.length - 1]);
    expect(heatColor(-1)).toEqual(HEAT_STOPS[0]);
    const mid = heatColor(0.125); // pola puta između prve i druge tačke
    expect(mid).toEqual([35, 75, 150]);
  });

  it('svetlina skale raste (redosled se čita i bez boja)', () => {
    const lum = ([r, g, b]: readonly number[]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    for (let i = 1; i < HEAT_STOPS.length; i++) {
      expect(lum(HEAT_STOPS[i])).toBeGreaterThan(lum(HEAT_STOPS[i - 1]));
    }
  });

  it('niceMax za osu grafika aktivnosti', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(7)).toBe(10);
    expect(niceMax(13)).toBe(20);
    expect(niceMax(40)).toBe(50);
    expect(niceMax(100)).toBe(100);
  });
});
