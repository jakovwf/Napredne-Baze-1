import { computed, inject } from '@angular/core';
import type { ReplayRange } from '@pixelboard/shared';
import { patchState, signalStore, withComputed, withMethods, withState } from '@ngrx/signals';
import { ReplayApi } from './replay-api';
import {
  ReplayPlayer,
  advanceTime,
  playableUntil,
  replayWindow,
  skipIdle,
  windowStart,
  type ReplaySpeed,
  type ReplayWindowId,
} from './replay-logic';

export const PREFETCH_BELOW = 1500;
export const END_PAUSE_MS = 1000;

interface ReplayState {
  status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  range: ReplayRange | null;
  time: number;
  playing: boolean;
  speed: ReplaySpeed;
  window: ReplayWindowId;
  buffering: boolean;
  frame: number;
  active: boolean;
}

const initialState: ReplayState = {
  status: 'idle',
  range: null,
  time: 0,
  playing: false,
  speed: 100,
  window: 'h1',
  buffering: false,
  frame: 0,
  active: false,
};

export const ReplayStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withComputed(({ range, window }) => ({
    windowFrom: computed(() => windowStart(range(), replayWindow(window()).ms)),
  })),
  withMethods((store, api = inject(ReplayApi)) => {
    let player: ReplayPlayer | null = null;
    let cursor: string | null = null;
    let loadingMore: Promise<void> | null = null;
    let seekId = 0;
    let runId = 0;
    let endTimer: ReturnType<typeof setTimeout> | undefined;

    function clearEndTimer(): void {
      if (endTimer) clearTimeout(endTimer);
      endTimer = undefined;
    }

    function stop(): void {
      runId++;
      clearEndTimer();
      patchState(store, { active: false, playing: false, buffering: false });
    }

    const end = () => store.range()?.to ?? 0;

    function loadMore(id: number): Promise<void> {
      if (!cursor || loadingMore) return loadingMore ?? Promise.resolve();
      const from = cursor;
      loadingMore = api
        .moves(from)
        .then((page) => {
          if (id !== seekId || !player) return;
          player.append(page.moves);
          cursor = page.nextCursor;
        })
        .catch(() => {
          if (id === seekId) patchState(store, { status: 'error', playing: false });
        })
        .finally(() => {
          loadingMore = null;
        });
      return loadingMore;
    }

    async function seek(t: number): Promise<void> {
      const id = ++seekId;
      clearEndTimer();
      const range = store.range();
      if (range?.from != null && range.to != null) {
        t = Math.min(Math.max(t, range.from), range.to);
      }
      patchState(store, { status: 'loading', time: t, buffering: false });
      try {
        const img = await api.snapshot(t);
        if (id !== seekId) return;
        player = new ReplayPlayer(img.width, img.height, img.data);
        cursor = img.cursor;
        loadingMore = null;
        while (cursor && (player.loadedUntil ?? -Infinity) <= t) {
          await loadMore(id);
          if (id !== seekId) return;
          if (store.status() === 'error') return;
        }
        player.applyUntil(t);
        patchState(store, { status: 'ready', time: t, frame: store.frame() + 1 });
      } catch {
        if (id === seekId) patchState(store, { status: 'error', playing: false });
      }
    }

    async function init(): Promise<void> {
      patchState(store, { status: 'loading', playing: false });
      try {
        const range = await api.range();
        if (range.from === null || range.to === null) {
          patchState(store, { status: 'empty', range });
          return;
        }
        patchState(store, { range });
        await seek(windowStart(range, replayWindow(store.window()).ms));
      } catch {
        patchState(store, { status: 'error' });
      }
    }

    function play(): void {
      if (store.status() !== 'ready') return;
      clearEndTimer();
      if (!cursor && store.time() >= end()) void seek(store.windowFrom());
      patchState(store, { playing: true });
    }

    return {
      init,
      seek,
      play,
      stop,

      async start(): Promise<void> {
        const run = ++runId;
        clearEndTimer();
        await init();
        if (run !== runId || store.status() !== 'ready') return;
        patchState(store, { active: true });
        play();
      },

      pause(): void {
        clearEndTimer();
        patchState(store, { playing: false });
      },

      setSpeed(speed: ReplaySpeed): void {
        patchState(store, { speed });
      },

      setWindow(id: ReplayWindowId): void {
        patchState(store, { window: id, speed: replayWindow(id).speed });
        if (store.active()) void seek(store.windowFrom());
      },

      tick(realMs: number): void {
        if (!store.playing() || store.status() !== 'ready' || !player) return;
        const limit = playableUntil(player.loadedUntil, cursor !== null, end());
        const from = skipIdle(store.time(), player.nextAt, store.speed());
        const wanted = advanceTime(from, realMs, store.speed());
        const time = Math.max(store.time(), Math.min(wanted, limit));
        const applied = player.applyUntil(time);
        const ended = !cursor && time >= limit;
        patchState(store, {
          time,
          buffering: wanted > limit && cursor !== null,
          playing: !ended,
          frame: applied > 0 ? store.frame() + 1 : store.frame(),
        });
        if (ended && store.active()) endTimer = setTimeout(stop, END_PAUSE_MS);
        if (cursor && player.pending < PREFETCH_BELOW) void loadMore(seekId);
      },

      player(): ReplayPlayer | null {
        return player;
      },
    };
  }),
);
