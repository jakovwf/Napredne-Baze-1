import type { ReplayMove } from '@pixelboard/shared';
import { describe, expect, it } from 'vitest';
import { ReplayPlayer, advanceTime, playableUntil } from './replay-logic';

describe('replay logika', () => {
  it('brzina se računa po vremenu poteza', () => {
    expect(advanceTime(1000, 16, 1)).toBe(1016);
    expect(advanceTime(1000, 16, 100)).toBe(2600);
    expect(advanceTime(1000, 1000, 1000)).toBe(1_001_000);
    expect(advanceTime(1000, -5, 10)).toBe(1000);
  });

  it('applyUntil primenjuje redom poteze sa vremenom <= t, kasniji potez na istom pikselu pobeđuje', () => {
    const p = new ReplayPlayer(4, 2, new Uint8Array(8));
    const moves: ReplayMove[] = [
      [100, 0, 0, 1],
      [200, 1, 0, 2],
      [200, 0, 0, 3],
      [300, 3, 1, 4],
      [400, 9, 9, 5], // van platna: preskače se
    ];
    p.append(moves);
    expect(p.applyUntil(99)).toBe(0);
    expect(p.applyUntil(200)).toBe(3);
    expect([...p.pixels]).toEqual([3, 2, 0, 0, 0, 0, 0, 0]);
    expect(p.pending).toBe(2);
    expect(p.applyUntil(1000)).toBe(1);
    expect(p.pixels[7]).toBe(4);
    expect(p.loadedUntil).toBe(400);
    expect(p.pending).toBe(0);
  });

  it('dok ima neučitanih stranica, vreme ne prelazi poslednji učitani potez', () => {
    expect(playableUntil(500, true, 10_000)).toBe(500);
    expect(playableUntil(null, true, 10_000)).toBe(-Infinity);
    expect(playableUntil(500, false, 10_000)).toBe(10_000);
    expect(playableUntil(12_000, false, 10_000)).toBe(12_000);
  });
});
