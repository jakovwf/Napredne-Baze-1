import type { ReplayMove, ReplayRange } from '@pixelboard/shared';

export const REPLAY_SPEEDS = [10, 100, 1000, 10000] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export type ReplayWindowId = 'm1' | 'm5' | 'm10' | 'h1' | 'all';

export interface ReplayWindow {
  id: ReplayWindowId;
  label: string;
  ms: number | null;
  speed: ReplaySpeed;
}

export const REPLAY_WINDOWS: readonly ReplayWindow[] = [
  { id: 'm1', label: '1 min', ms: 60_000, speed: 10 },
  { id: 'm5', label: '5 min', ms: 5 * 60_000, speed: 10 },
  { id: 'm10', label: '10 min', ms: 10 * 60_000, speed: 100 },
  { id: 'h1', label: '1 h', ms: 60 * 60_000, speed: 100 },
  { id: 'all', label: 'Sve', ms: null, speed: 1000 },
];

export const IDLE_REAL_MS = 500;

export function replayWindow(id: ReplayWindowId): ReplayWindow {
  return REPLAY_WINDOWS.find((w) => w.id === id) ?? REPLAY_WINDOWS[REPLAY_WINDOWS.length - 1];
}

export function windowStart(range: ReplayRange | null, windowMs: number | null): number {
  if (!range || range.from === null || range.to === null) return 0;
  if (windowMs === null) return range.from;
  return Math.max(range.from, range.to - windowMs);
}

export function skipIdle(time: number, nextAt: number | null, speed: number): number {
  if (nextAt === null) return time;
  return nextAt - time > speed * IDLE_REAL_MS ? nextAt : time;
}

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

  get nextAt(): number | null {
    return this.next < this.queue.length ? this.queue[this.next][0] : null;
  }

  get pending(): number {
    return this.queue.length - this.next;
  }
}
