import type {
  ListedPixel,
  OwnedPixel,
  PixelRect,
  PixelsListedPayload,
  PixelsPurchasedPayload,
} from '@pixelboard/shared';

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

/** pikseli na prodaju po ključu "x:y" */
export type ListingMap = Record<string, ListedPixel>;

export function toListingMap(list: readonly ListedPixel[]): ListingMap {
  const map: ListingMap = {};
  for (const l of list) map[pixelKey(l.x, l.y)] = l;
  return map;
}

/** ključevi svih piksela pravougaonika */
function keysOf(rect: PixelRect): string[] {
  const keys: string[] = [];
  for (let y = rect.y1; y <= rect.y2; y++) {
    for (let x = rect.x1; x <= rect.x2; x++) keys.push(pixelKey(x, y));
  }
  return keys;
}

/**
 * oglas ili skidanje oglasa za pravougaonik. oglas se upisuje samo za piksele koje klijent zna kao
 * prodavčeve (istek oglasa je istek vlasništva), a cena null briše oglase iz pravougaonika.
 */
export function applyListed(
  listings: ListingMap,
  owned: OwnedMap,
  p: PixelsListedPayload,
): ListingMap {
  const next = { ...listings };
  for (const key of keysOf(p)) {
    const pixel = owned[key];
    if (p.price === null) delete next[key];
    else if (pixel && pixel.ownerId === p.sellerId) {
      next[key] = {
        x: pixel.x,
        y: pixel.y,
        price: p.price,
        sellerId: p.sellerId,
        sellerName: p.sellerName,
        expiresAt: pixel.expiresAt,
      };
    }
  }
  return next;
}

/** kupovina briše oglase za sve piksele pravougaonika (prodati ili zaostali) */
export function dropListingsIn(listings: ListingMap, rect: PixelRect): ListingMap {
  let next = listings;
  for (const key of keysOf(rect)) {
    if (key in next) {
      if (next === listings) next = { ...listings };
      delete next[key];
    }
  }
  return next;
}

/** isti objekat kad nijedan oglas nije istekao (oglas važi koliko vlasništvo) */
export function dropExpiredListings(listings: ListingMap, now: number): ListingMap {
  let changed = false;
  const next: ListingMap = {};
  for (const [key, l] of Object.entries(listings)) {
    if (l.expiresAt > now) next[key] = l;
    else changed = true;
  }
  return changed ? next : listings;
}

/** šta se nalazi u izboru: moji pikseli, tuđi na prodaju, tuđi koji nisu na prodaju, slobodni */
export interface SelectionSummary {
  mine: number;
  /** tuđi pikseli na prodaju */
  listed: number;
  /** tuđi pikseli koji se ne mogu kupiti */
  locked: number;
  free: number;
  /** zbir cena oglasa tuđih piksela na prodaju */
  listedTotal: number;
}

export function summarizeSelection(
  rect: PixelRect,
  owned: OwnedMap,
  listings: ListingMap,
  userId: string | undefined,
  now: number,
): SelectionSummary {
  const out: SelectionSummary = { mine: 0, listed: 0, locked: 0, free: 0, listedTotal: 0 };
  for (const key of keysOf(rect)) {
    const pixel = owned[key];
    if (!pixel || pixel.expiresAt <= now) out.free++;
    else if (pixel.ownerId === userId) out.mine++;
    else if (listings[key]) {
      out.listed++;
      out.listedTotal += listings[key].price;
    } else out.locked++;
  }
  return out;
}
