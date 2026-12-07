import { Injectable } from '@nestjs/common';
import { CassandraService } from '../cassandra/cassandra.service';
import type { SnapshotMeta } from './snapshots.service';

export interface StoredMove {
  placedAt: Date;
  seq: number;
  x: number;
  y: number;
  color: number;
  userId: string;
}

export interface MovesCursor {
  placedAt: Date;
  /** potezi sa (placed_at, seq) strogo posle ovog para; seq = -1 znači "svi posle placed_at" */
  seq: number;
}

export const HOUR_MS = 3_600_000;

export function bucketOf(date: Date): string {
  return date.toISOString().slice(0, 13).replace(/[-T]/g, '');
}

export function hourStart(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/**
 * kursor za prvi potez posle snapshot-a. ID poruke je (ms, seq), a moves_by_time je klasterovan
 * po (placed_at, seq), pa je "posle snapshot-a" tačno (placed_at, seq) > (ms, seq): nijedan
 * potez nije izgubljen ni primenjen dvaput, ni kad više poteza ima isti ms.
 * za '0-0' (snapshot #0, prazno platno) kreće se od početka sata u kom je taken_at.
 */
export function cursorAfterSnapshot(meta: SnapshotMeta): MovesCursor {
  const m = /^(\d+)-(\d+)$/.exec(meta.lastStreamId);
  if (!m || meta.lastStreamId === '0-0') {
    return { placedAt: new Date(hourStart(meta.takenAt.getTime())), seq: -1 };
  }
  return { placedAt: new Date(Number(m[1])), seq: Number(m[2]) };
}

/**
 * hronološki iterator nad moves_by_time. prolazi satne bucket-e od bucket-a kursora do `until`;
 * prvi bucket se čita tuple relacijom na clustering kolonama ((placed_at, seq) > (?, ?)),
 * ostali u celini. svaki upit pogađa tačno jednu particiju.
 */
@Injectable()
export class MovesReaderService {
  constructor(private readonly db: CassandraService) {}

  async *read(
    after: MovesCursor,
    until: Date = new Date(),
    fetchSize = 5000,
  ): AsyncGenerator<StoredMove[]> {
    const startHour = hourStart(after.placedAt.getTime());
    for (let h = startHour; h <= until.getTime(); h += HOUR_MS) {
      const bucket = bucketOf(new Date(h));
      const first = h === startHour;
      const query = first
        ? 'SELECT placed_at, seq, x, y, color, user_id FROM moves_by_time WHERE bucket = ? AND (placed_at, seq) > (?, ?)'
        : 'SELECT placed_at, seq, x, y, color, user_id FROM moves_by_time WHERE bucket = ?';
      const params = first ? [bucket, after.placedAt, after.seq] : [bucket];

      let pageState: string | undefined;
      do {
        // jedna stranica poteza iz jedne satne particije
        const res = await this.db.client.execute(query, params, {
          prepare: true,
          fetchSize,
          pageState,
        });
        if (res.rows.length > 0) {
          yield res.rows.map((r) => ({
            placedAt: r['placed_at'] as Date,
            seq: r['seq'] as number,
            x: r['x'] as number,
            y: r['y'] as number,
            color: r['color'] as number,
            userId: String(r['user_id']),
          }));
        }
        pageState = res.pageState ?? undefined;
      } while (pageState);
    }
  }

  /**
   * vreme poslednjeg upisanog poteza, tražeći unazad najviše `hours` satnih bucket-a od `now`
   * (jedan upit po particiji, obrnut clustering poredak + LIMIT 1); null ako ga nema
   */
  async latestMoveAt(now: number, hours = 24): Promise<number | null> {
    for (let i = 0, h = hourStart(now); i < hours; i++, h -= HOUR_MS) {
      const res = await this.db.execute(
        'SELECT placed_at FROM moves_by_time WHERE bucket = ? ORDER BY placed_at DESC, seq DESC LIMIT 1',
        [bucketOf(new Date(h))],
      );
      const at = res.first()?.['placed_at'] as Date | undefined;
      if (at) return at.getTime();
    }
    return null;
  }
}
