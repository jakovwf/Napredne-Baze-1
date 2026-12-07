import { cursorAfterSnapshot } from '../snapshot/moves-reader.service';
import type { SnapshotMeta } from '../snapshot/snapshots.service';
import { decodeMovesCursor, encodeMovesCursor } from './replay.service';

const meta = (lastStreamId: string, takenAt: number): SnapshotMeta => ({
  snapshotId: 's',
  takenAt: new Date(takenAt),
  canvasVersion: 1,
  lastStreamId,
  width: 1,
  height: 1,
});

describe('replay kursor', () => {
  it('tam i nazad, i seq -1', () => {
    const c = { placedAt: new Date(1_700_000_000_123), seq: 4 };
    expect(encodeMovesCursor(c)).toBe('1700000000123.4');
    expect(decodeMovesCursor('1700000000123.4')).toEqual(c);
    expect(decodeMovesCursor('5.-1')).toEqual({
      placedAt: new Date(5),
      seq: -1,
    });
  });

  it('neispravan kursor je null', () => {
    for (const raw of [
      '',
      'abc',
      '1-2',
      '1.-2',
      '1.2.3',
      '99999999999999999.1',
    ]) {
      expect(decodeMovesCursor(raw)).toBeNull();
    }
  });

  it('posle snapshot-a: od (ms, seq) iz last_stream_id, a za 0-0 od početka sata', () => {
    expect(cursorAfterSnapshot(meta('1000-7', 5000))).toEqual({
      placedAt: new Date(1000),
      seq: 7,
    });
    const takenAt = Date.UTC(2026, 11, 7, 13, 25);
    expect(cursorAfterSnapshot(meta('0-0', takenAt))).toEqual({
      placedAt: new Date(Date.UTC(2026, 11, 7, 13)),
      seq: -1,
    });
  });
});
