import { TestBed } from '@angular/core/testing';
import type { ReplayMovesPage, ReplayRange } from '@pixelboard/shared';
import { vi } from 'vitest';
import { ReplayApi, type ReplayImage } from './replay-api';
import { ReplayStore } from './replay.store';

/** platno 2×1; snapshot u t=1000 sa bojama [7, 7]; potezi od 1000 do 5000 u dve stranice */
function fakeApi() {
  const pages: Record<string, ReplayMovesPage> = {
    c0: {
      moves: [
        [1500, 0, 0, 1],
        [2000, 1, 0, 2],
      ],
      nextCursor: 'c1',
    },
    c1: {
      moves: [
        [3000, 0, 0, 3],
        [5000, 1, 0, 4],
      ],
      nextCursor: null,
    },
  };
  return {
    range: vi.fn(async (): Promise<ReplayRange> => ({ from: 1000, to: 5000 })),
    snapshot: vi.fn(async (): Promise<ReplayImage> => ({
      data: new Uint8Array([7, 7]),
      width: 2,
      height: 1,
      snapshotAt: 1000,
      cursor: 'c0',
    })),
    moves: vi.fn(async (cursor: string) => pages[cursor]),
  };
}

describe('ReplayStore', () => {
  let api: ReturnType<typeof fakeApi>;
  let store: InstanceType<typeof ReplayStore>;

  beforeEach(() => {
    api = fakeApi();
    TestBed.configureTestingModule({ providers: [{ provide: ReplayApi, useValue: api }] });
    store = TestBed.inject(ReplayStore);
  });

  const pixels = () => [...(store.player()?.pixels ?? [])];

  it('init: opseg, snapshot za početak i primena poteza do početka', async () => {
    await store.init();
    expect(store.status()).toBe('ready');
    expect(store.time()).toBe(1000);
    expect(api.snapshot).toHaveBeenCalledWith(1000);
    expect(pixels()).toEqual([7, 7]);
  });

  it('reprodukcija po vremenu poteza: x1000 za 1 ms pomera 1 s', async () => {
    await store.init();
    store.setSpeed(1000);
    store.play();
    store.tick(0.5); // 1000 + 500 ms
    expect(store.time()).toBe(1500);
    expect(pixels()).toEqual([1, 7]);
    store.tick(0.4); // 1900: drugi potez (2000) još nije
    expect(pixels()).toEqual([1, 7]);
  });

  it('kraj učitanog dela: čeka sledeću stranicu (buffering), pa nastavlja do kraja', async () => {
    await store.init();
    store.setSpeed(1000);
    store.play();
    store.tick(10); // želi 11000, ali učitano je samo do 2000
    expect(store.time()).toBe(2000);
    expect(store.buffering()).toBe(true);
    await vi.waitFor(() => expect(api.moves).toHaveBeenCalledWith('c1'));
    await vi.waitFor(() => expect(store.player()?.loadedUntil).toBe(5000));
    store.tick(10);
    expect(store.time()).toBe(5000);
    expect(pixels()).toEqual([3, 4]);
    expect(store.playing()).toBe(false); // kraj
  });

  it('premotavanje: ponovo snapshot za taj trenutak + potezi do njega', async () => {
    await store.init();
    await store.seek(3500);
    expect(api.snapshot).toHaveBeenLastCalledWith(3500);
    expect(store.time()).toBe(3500);
    expect(pixels()).toEqual([3, 2]);
    // premotavanje unazad vraća stariju sliku
    await store.seek(1600);
    expect(pixels()).toEqual([1, 7]);
    // van opsega se odseca
    await store.seek(99_999);
    expect(store.time()).toBe(5000);
  });

  it('pauza zaustavlja vreme', async () => {
    await store.init();
    store.play();
    store.pause();
    store.tick(1000);
    expect(store.time()).toBe(1000);
  });

  it('bez podataka: status empty', async () => {
    api.range.mockResolvedValueOnce({ from: null, to: null });
    await store.init();
    expect(store.status()).toBe('empty');
  });
});
