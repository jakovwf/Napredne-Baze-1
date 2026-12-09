import type { OwnedPixel } from '@pixelboard/shared';
import {
  applyPurchase,
  countOwnedBy,
  dropExpiredPixels,
  formatDuration,
  nextExpiry,
  ownerAt,
  pixelKey,
  toOwnedMap,
} from './market-logic';

const px = (x: number, y: number, ownerId: string, expiresAt: number): OwnedPixel => ({
  x,
  y,
  ownerId,
  ownerName: ownerId,
  expiresAt,
});

describe('market-logic', () => {
  it('toOwnedMap i pixelKey: ključ je "x:y", isti kao polje u Redis hash-u', () => {
    const map = toOwnedMap([px(3, 4, 'a', 100)]);
    expect(Object.keys(map)).toEqual(['3:4']);
    expect(pixelKey(3, 4)).toBe('3:4');
  });

  it('applyPurchase upisuje svaki piksel pravougaonika i zamenjuje raniji unos', () => {
    const start = toOwnedMap([px(1, 1, 'stari', 50)]);
    const next = applyPurchase(start, {
      x1: 1,
      y1: 1,
      x2: 2,
      y2: 1,
      ownerId: 'novi',
      ownerName: 'Novi',
      expiresAt: 900,
    });
    expect(Object.keys(next).sort()).toEqual(['1:1', '2:1']);
    expect(next['1:1']).toEqual({ x: 1, y: 1, ownerId: 'novi', ownerName: 'Novi', expiresAt: 900 });
    expect(start['1:1'].ownerId).toBe('stari'); // početni objekat nije menjan
  });

  it('dropExpiredPixels vraća isti objekat kad ništa nije isteklo', () => {
    const map = toOwnedMap([px(0, 0, 'a', 100), px(1, 0, 'a', 200)]);
    expect(dropExpiredPixels(map, 50)).toBe(map);
    const next = dropExpiredPixels(map, 100); // istek tačno sada je isteklo
    expect(Object.keys(next)).toEqual(['1:0']);
  });

  it('ownerAt ne vraća vlasništvo kojem je istekao rok', () => {
    const map = toOwnedMap([px(5, 5, 'a', 100)]);
    expect(ownerAt(map, 5, 5, 99)?.ownerId).toBe('a');
    expect(ownerAt(map, 5, 5, 100)).toBeUndefined();
    expect(ownerAt(map, 6, 5, 0)).toBeUndefined();
  });

  it('countOwnedBy i nextExpiry računaju samo piksele tog korisnika', () => {
    const map = toOwnedMap([px(0, 0, 'a', 300), px(1, 0, 'a', 200), px(2, 0, 'b', 100)]);
    expect(countOwnedBy(map, 'a')).toBe(2);
    expect(nextExpiry(map, 'a')).toBe(200);
    expect(nextExpiry(map, 'nema')).toBeNull();
  });

  it('formatDuration: sekunde, minuti, sati', () => {
    expect(formatDuration(40_000)).toBe('40 s');
    expect(formatDuration(61_000)).toBe('2 min'); // zaokruženo naviše
    expect(formatDuration(12 * 60_000)).toBe('12 min');
    expect(formatDuration(24 * 3_600_000)).toBe('24 h');
    expect(formatDuration(3_900_000)).toBe('1 h 5 min');
    expect(formatDuration(-5)).toBe('0 s');
  });
});
