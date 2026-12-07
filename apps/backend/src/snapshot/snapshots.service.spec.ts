import { type SnapshotMeta, snapshotsToPrune } from './snapshots.service';

const snap = (
  version: number,
  lastStreamId = `${version}-0`,
): SnapshotMeta => ({
  snapshotId: `s${version}`,
  takenAt: new Date(version * 1000),
  canvasVersion: version,
  lastStreamId,
  width: 1,
  height: 1,
});

/** lista kao iz Cassandre: najnoviji prvi */
const newestFirst = (...s: SnapshotMeta[]) => [...s].reverse();

describe('snapshotsToPrune', () => {
  it('čuva #0 i poslednjih keep', () => {
    const list = newestFirst(
      snap(0, '0-0'),
      snap(1),
      snap(2),
      snap(3),
      snap(4),
    );
    expect(snapshotsToPrune(list, 2).map((s) => s.canvasVersion)).toEqual([
      2, 1,
    ]);
  });

  it('bez #0 radi kao ranije: briše sve osim poslednjih keep', () => {
    const list = newestFirst(snap(1), snap(2), snap(3));
    expect(snapshotsToPrune(list, 2).map((s) => s.canvasVersion)).toEqual([1]);
  });

  it('dok ima <= keep (+ #0) ništa se ne briše', () => {
    expect(
      snapshotsToPrune(newestFirst(snap(0, '0-0'), snap(1), snap(2)), 2),
    ).toEqual([]);
    expect(snapshotsToPrune([], 3)).toEqual([]);
  });

  it('verzija 0 sa pravim stream ID-em nije #0', () => {
    const list = newestFirst(snap(0, '5-0'), snap(1), snap(2));
    expect(snapshotsToPrune(list, 2).map((s) => s.canvasVersion)).toEqual([0]);
  });
});
