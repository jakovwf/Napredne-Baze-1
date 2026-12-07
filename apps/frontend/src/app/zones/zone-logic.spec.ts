import type { Zone } from '@pixelboard/shared';
import { describe, expect, it } from 'vitest';
import {
  formatRemaining,
  rectArea,
  rectFromPoints,
  rectHeight,
  rectWidth,
  rectsOverlap,
  remainingMs,
  zoneAt,
} from './zone-logic';

const zone = (over: Partial<Zone> = {}): Zone => ({
  id: 'z1',
  ownerId: 'u1',
  ownerName: 'pera',
  x1: 10,
  y1: 10,
  x2: 19,
  y2: 14,
  lockedAt: 0,
  expiresAt: 1000,
  ...over,
});

describe('izbor zone', () => {
  it('pravougaonik od dve tačke u bilo kom smeru, uključive koordinate', () => {
    const r = rectFromPoints({ x: 9, y: 2 }, { x: 3, y: 7 }, 300, 300);
    expect(r).toEqual({ x1: 3, y1: 2, x2: 9, y2: 7 });
    expect(rectWidth(r)).toBe(7);
    expect(rectHeight(r)).toBe(6);
    expect(rectArea(r)).toBe(42);
    expect(rectArea(rectFromPoints({ x: 5, y: 5 }, { x: 5, y: 5 }, 300, 300))).toBe(1);
  });

  it('prevlačenje van platna se odseca na ivicu', () => {
    expect(rectFromPoints({ x: -4, y: 290 }, { x: 10, y: 400 }, 300, 300)).toEqual({
      x1: 0,
      y1: 290,
      x2: 10,
      y2: 299,
    });
  });

  it('preklapanje kao u lock_zone.lua: zajednička ivica jeste preklapanje, susedne zone nisu', () => {
    const a = { x1: 10, y1: 10, x2: 19, y2: 19 };
    expect(rectsOverlap(a, { x1: 19, y1: 19, x2: 25, y2: 25 })).toBe(true);
    expect(rectsOverlap(a, { x1: 20, y1: 10, x2: 29, y2: 19 })).toBe(false);
    expect(rectsOverlap(a, { x1: 0, y1: 0, x2: 30, y2: 30 })).toBe(true);
  });
});

describe('aktivne zone i preostalo vreme', () => {
  it('zoneAt nalazi zonu koja sadrži piksel, samo dok nije istekla', () => {
    const zones = [zone()];
    expect(zoneAt(zones, 10, 14, 500)?.id).toBe('z1');
    expect(zoneAt(zones, 19, 10, 500)?.id).toBe('z1');
    expect(zoneAt(zones, 20, 10, 500)).toBeUndefined();
    expect(zoneAt(zones, 15, 12, 1000)).toBeUndefined();
  });

  it('preostalo vreme i prikaz m:ss, zaokruženo naviše na sekundu', () => {
    expect(remainingMs(10_000, 4_000)).toBe(6_000);
    expect(remainingMs(10_000, 12_000)).toBe(0);
    expect(formatRemaining(5 * 60_000)).toBe('5:00');
    expect(formatRemaining(61_000)).toBe('1:01');
    expect(formatRemaining(59_001)).toBe('1:00');
    expect(formatRemaining(1)).toBe('0:01');
    expect(formatRemaining(0)).toBe('0:00');
  });
});
