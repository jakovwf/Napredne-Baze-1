import { inject } from '@angular/core';
import type { ReplayRange } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { ReplayApi } from './replay-api';
import { ReplayPlayer, advanceTime, playableUntil, type ReplaySpeed } from './replay-logic';

/** kad u redu ostane manje poteza od ovoga, sledeća stranica se učitava u pozadini */
export const PREFETCH_BELOW = 1500;

interface ReplayState {
  status: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  range: ReplayRange | null;
  /** trenutno vreme replay-a (ms) */
  time: number;
  playing: boolean;
  speed: ReplaySpeed;
  /** reprodukcija čeka sledeću stranicu poteza */
  buffering: boolean;
  /** raste pri svakoj promeni piksela; komponenta tada ponovo iscrtava */
  frame: number;
}

const initialState: ReplayState = {
  status: 'idle',
  range: null,
  time: 0,
  playing: false,
  speed: 100,
  buffering: false,
  frame: 0,
};

/** replay crteža: stanje u signalima, bafer platna u ReplayPlayer-u (van store-a) */
export const ReplayStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, api = inject(ReplayApi)) => {
    let player: ReplayPlayer | null = null;
    let cursor: string | null = null;
    let loadingMore: Promise<void> | null = null;
    /** svako premotavanje dobija novi broj; zastareli odgovori se odbacuju */
    let seekId = 0;

    const end = () => store.range()?.to ?? 0;

    /** sledeća stranica poteza; najviše jedan zahtev odjednom */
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

    /** premotavanje: snapshot za t, pa potezi od snapshot-a do t primenjeni odjednom */
    async function seek(t: number): Promise<void> {
      const id = ++seekId;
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

    return {
      async init(): Promise<void> {
        patchState(store, { status: 'loading', playing: false });
        try {
          const range = await api.range();
          if (range.from === null || range.to === null) {
            patchState(store, { status: 'empty', range });
            return;
          }
          patchState(store, { range });
          await seek(range.from);
        } catch {
          patchState(store, { status: 'error' });
        }
      },

      seek,

      play(): void {
        if (store.status() !== 'ready') return;
        // sa kraja kreće ispočetka
        if (!cursor && store.time() >= end()) void seek(store.range()?.from ?? 0);
        patchState(store, { playing: true });
      },

      pause(): void {
        patchState(store, { playing: false });
      },

      setSpeed(speed: ReplaySpeed): void {
        patchState(store, { speed });
      },

      /** jedan korak reprodukcije (poziva se iz requestAnimationFrame) */
      tick(realMs: number): void {
        if (!store.playing() || store.status() !== 'ready' || !player) return;
        const limit = playableUntil(player.loadedUntil, cursor !== null, end());
        const wanted = advanceTime(store.time(), realMs, store.speed());
        const time = Math.max(store.time(), Math.min(wanted, limit));
        const applied = player.applyUntil(time);
        const ended = !cursor && time >= limit;
        patchState(store, {
          time,
          buffering: wanted > limit && cursor !== null,
          playing: !ended,
          frame: applied > 0 ? store.frame() + 1 : store.frame(),
        });
        if (cursor && player.pending < PREFETCH_BELOW) void loadMore(seekId);
      },

      /** bafer za iscrtavanje (null pre prvog učitavanja) */
      player(): ReplayPlayer | null {
        return player;
      },
    };
  }),
);
