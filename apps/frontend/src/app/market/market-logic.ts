import type { OwnedPixel, PixelsPurchasedPayload } from '@pixelboard/shared';

/** kupljeni pikseli po ključu "x:y" (isti oblik kao polje u Redis hash-u pixels:owners) */
export type OwnedMap = Record<string, OwnedPixel>;

export function pixelKey(x: number, y: number): string {
  return `${x}:${y}`;
}

export function toOwnedMap(list: readonly OwnedPixel[]): OwnedMap {
  const map: OwnedMap = {};
  for (const p of list) map[pixelKey(p.x, p.y)] = p;
  return map;
}

/** upisuje svaki piksel pravougaonika kupovine (kasnija kupovina zamenjuje raniju) */
export function applyPurchase(owned: OwnedMap, p: PixelsPurchasedPayload): OwnedMap {
  const next = { ...owned };
  for (let y = p.y1; y <= p.y2; y++) {
    for (let x = p.x1; x <= p.x2; x++) {
      next[pixelKey(x, y)] = {
        x,
        y,
        ownerId: p.ownerId,
        ownerName: p.ownerName,
        expiresAt: p.expiresAt,
      };
    }
  }
  return next;
}

/** isti objekat kad ništa nije isteklo, da signal ne javlja promenu bez potrebe */
export function dropExpiredPixels(owned: OwnedMap, now: number): OwnedMap {
  let changed = false;
  const next: OwnedMap = {};
  for (const [key, p] of Object.entries(owned)) {
    if (p.expiresAt > now) next[key] = p;
    else changed = true;
  }
  return changed ? next : owned;
}

/** vlasništvo koje još traje nad pikselom, ili undefined */
export function ownerAt(
  owned: OwnedMap,
  x: number,
  y: number,
  now: number,
): OwnedPixel | undefined {
  const p = owned[pixelKey(x, y)];
  return p && p.expiresAt > now ? p : undefined;
}

/** najranije vreme isteka među pikselima korisnika, ili null ako ih nema */
export function nextExpiry(owned: OwnedMap, userId: string): number | null {
  let min: number | null = null;
  for (const p of Object.values(owned)) {
    if (p.ownerId === userId && (min === null || p.expiresAt < min)) min = p.expiresAt;
  }
  return min;
}

export function countOwnedBy(owned: OwnedMap, userId: string): number {
  let n = 0;
  for (const p of Object.values(owned)) if (p.ownerId === userId) n++;
  return n;
}

/** trajanje za prikaz: "24 h", "1 h 5 min", "12 min", "40 s" (vlasništvo traje sate, ne sekunde) */
export function formatDuration(ms: number): string {
  const total = Math.ceil(Math.max(0, ms) / 1000);
  if (total < 60) return `${total} s`;
  const minutes = Math.ceil(total / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
