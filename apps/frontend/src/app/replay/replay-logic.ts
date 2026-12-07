import type { ReplayMove } from '@pixelboard/shared';

export const REPLAY_SPEEDS = [1, 10, 100, 1000] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

/** novo vreme replay-a: brzina se računa po vremenu poteza (x10 = 10 s poteza za 1 s) */
export function advanceTime(time: number, realMs: number, speed: number): number {
  return time + Math.max(0, realMs) * speed;
}

/**
 * do kog trenutka replay sme da ide: dok ima neučitanih stranica, najviše do poslednjeg
 * učitanog poteza (dalje se čeka učitavanje); kad je sve učitano, do kraja opsega
 */
export function playableUntil(loadedUntil: number | null, hasMore: boolean, end: number): number {
  if (!hasMore) return Math.max(end, loadedUntil ?? end);
  return loadedUntil ?? -Infinity;
}

/**
 * platno replay-a: bafer boja i red učitanih poteza (rastuće po vremenu).
 * applyUntil primenjuje redom sve poteze sa vremenom <= t.
 */
export class ReplayPlayer {
  private queue: ReplayMove[] = [];
  private next = 0;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly pixels: Uint8Array,
  ) {}

  /** dodaje stranicu poteza (server ih vraća rastuće) */
  append(moves: readonly ReplayMove[]): void {
    // primenjeni potezi se odbacuju, da red ne raste dok replay traje
    if (this.next > 10_000) {
      this.queue = this.queue.slice(this.next);
      this.next = 0;
    }
    for (const m of moves) this.queue.push(m);
  }

  /** vraća broj primenjenih poteza */
  applyUntil(t: number): number {
    let applied = 0;
    const { queue, width, height, pixels } = this;
    while (this.next < queue.length && queue[this.next][0] <= t) {
      const [, x, y, color] = queue[this.next++];
      if (x >= 0 && y >= 0 && x < width && y < height) {
        pixels[y * width + x] = color;
        applied++;
      }
    }
    return applied;
  }

  /** vreme poslednjeg učitanog poteza, ili null */
  get loadedUntil(): number | null {
    return this.queue.length > 0 ? this.queue[this.queue.length - 1][0] : null;
  }

  /** broj učitanih a još neprimenjenih poteza */
  get pending(): number {
    return this.queue.length - this.next;
  }
}
