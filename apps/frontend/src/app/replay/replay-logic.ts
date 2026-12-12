import type { ReplayMove } from '@pixelboard/shared';

export const REPLAY_SPEEDS = [10, 100, 1000, 10000] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export function advanceTime(time: number, realMs: number, speed: number): number {
  return time + Math.max(0, realMs) * speed;
}

export function playableUntil(loadedUntil: number | null, hasMore: boolean, end: number): number {
  if (!hasMore) return Math.max(end, loadedUntil ?? end);
  return loadedUntil ?? -Infinity;
}

export class ReplayPlayer {
  private queue: ReplayMove[] = [];
  private next = 0;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly pixels: Uint8Array,
  ) {}

  append(moves: readonly ReplayMove[]): void {
    if (this.next > 10_000) {
      this.queue = this.queue.slice(this.next);
      this.next = 0;
    }
    for (const m of moves) this.queue.push(m);
  }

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

  get loadedUntil(): number | null {
    return this.queue.length > 0 ? this.queue[this.queue.length - 1][0] : null;
  }

  get pending(): number {
    return this.queue.length - this.next;
  }
}
