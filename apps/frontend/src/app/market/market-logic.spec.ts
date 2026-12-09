import type { OwnedPixel } from '@pixelboard/shared';
import {
  applyListed,
  applyPurchase,
  countOwnedBy,
  dropExpiredListings,
  dropListingsIn,
  dropExpiredPixels,
  formatDuration,
  nextExpiry,
  ownerAt,
  pixelKey,
  summarizeSelection,
  toListingMap,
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

describe('oglasi', () => {
  const owned = toOwnedMap([px(0, 0, 'a', 500), px(1, 0, 'a', 600), px(2, 0, 'b', 700)]);

  it('applyListed upisuje samo prodavčeve piksele, sa istekom njegovog vlasništva', () => {
    const next = applyListed({}, owned, {
      x1: 0,
      y1: 0,
      x2: 2,
      y2: 0,
      sellerId: 'a',
      sellerName: 'a',
      price: 30,
    });
    expect(Object.keys(next)).toEqual(['0:0', '1:0']);
    expect(next['1:0']).toMatchObject({ price: 30, expiresAt: 600, sellerId: 'a' });
  });

  it('applyListed sa cenom null briše oglase iz pravougaonika', () => {
    const start = toListingMap([
      { x: 0, y: 0, price: 5, sellerId: 'a', sellerName: 'a', expiresAt: 500 },
      { x: 1, y: 0, price: 5, sellerId: 'a', sellerName: 'a', expiresAt: 600 },
    ]);
    const next = applyListed(start, owned, {
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      sellerId: 'a',
      sellerName: 'a',
      price: null,
    });
    expect(Object.keys(next)).toEqual(['1:0']);
    expect(Object.keys(start)).toHaveLength(2); // početni objekat nije menjan
  });

  it('dropListingsIn vraća isti objekat kad u pravougaoniku nema oglasa', () => {
    const map = toListingMap([
      { x: 5, y: 5, price: 5, sellerId: 'a', sellerName: 'a', expiresAt: 500 },
    ]);
    expect(dropListingsIn(map, { x1: 0, y1: 0, x2: 2, y2: 2 })).toBe(map);
    expect(dropListingsIn(map, { x1: 5, y1: 5, x2: 6, y2: 6 })).toEqual({});
  });

  it('dropExpiredListings uklanja istekle oglase', () => {
    const map = toListingMap([
      { x: 0, y: 0, price: 5, sellerId: 'a', sellerName: 'a', expiresAt: 100 },
      { x: 1, y: 0, price: 5, sellerId: 'a', sellerName: 'a', expiresAt: 200 },
    ]);
    expect(dropExpiredListings(map, 50)).toBe(map);
    expect(Object.keys(dropExpiredListings(map, 100))).toEqual(['1:0']);
  });

  it('summarizeSelection razvrstava piksele u izboru', () => {
    const listings = toListingMap([
      { x: 2, y: 0, price: 40, sellerId: 'b', sellerName: 'b', expiresAt: 700 },
    ]);
    const sum = summarizeSelection({ x1: 0, y1: 0, x2: 4, y2: 0 }, owned, listings, 'a', 100);
    // (0,0) i (1,0) su moji, (2,0) je tuđ na prodaju, (3,0) i (4,0) su slobodni
    expect(sum).toEqual({ mine: 2, listed: 1, locked: 0, free: 2, listedTotal: 40 });
    // tuđ piksel koji nije na prodaji je zaključan; istekao je slobodan
    const locked = summarizeSelection({ x1: 2, y1: 0, x2: 2, y2: 0 }, owned, {}, 'a', 100);
    expect(locked.locked).toBe(1);
    expect(summarizeSelection({ x1: 0, y1: 0, x2: 0, y2: 0 }, owned, {}, 'a', 500).free).toBe(1);
  });
});
