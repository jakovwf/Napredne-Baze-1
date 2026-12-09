import type { OwnedPixel } from '@pixelboard/shared';

/**
 * vlasništvo nad pikselom u hash-u pixels:owners: polje je "x:y", vrednost je
 * "vlasnikId|istekMs|vlasnikIme". isti oblik pišu buy_pixels.lua i obnova iz Cassandre,
 * a čita ga place_pixel.lua.
 */
export function ownerField(x: number, y: number): string {
  return `${x}:${y}`;
}

export function ownerValue(
  ownerId: string,
  expiresAt: number,
  ownerName: string,
): string {
  return `${ownerId}|${expiresAt}|${ownerName}`;
}

/** null za polje ili vrednost koji nisu u očekivanom obliku */
export function parseOwnedPixel(
  field: string,
  value: string,
): OwnedPixel | null {
  const f = /^(\d+):(\d+)$/.exec(field);
  const v = /^([^|]+)\|(\d+)\|(.*)$/.exec(value);
  if (!f || !v) return null;
  return {
    x: Number(f[1]),
    y: Number(f[2]),
    ownerId: v[1],
    expiresAt: Number(v[2]),
    ownerName: v[3],
  };
}
