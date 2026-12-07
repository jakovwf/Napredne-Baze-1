import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  ReplayMove,
  ReplayMovesPage,
  ReplayRange,
} from '@pixelboard/shared';
import { APP_CONFIG, type AppConfig } from '../config/config';
import {
  HOUR_MS,
  MovesCursor,
  MovesReaderService,
  cursorAfterSnapshot,
  hourStart,
} from '../snapshot/moves-reader.service';
import { SnapshotsService } from '../snapshot/snapshots.service';

/** koliko satnih particija jedan zahtev najviše pregleda (prazni sati koštaju po jedan upit) */
export const REPLAY_SCAN_HOURS = 24;

/** kursor je "<ms>.<seq>": potezi sa (placed_at, seq) strogo posle tog para; seq -1 = od ms */
export function encodeMovesCursor(c: MovesCursor): string {
  return `${c.placedAt.getTime()}.${c.seq}`;
}

export function decodeMovesCursor(raw: string): MovesCursor | null {
  const m = /^(\d{1,16})\.(-1|\d{1,10})$/.exec(raw);
  if (!m) return null;
  const placedAt = new Date(Number(m[1]));
  if (Number.isNaN(placedAt.getTime())) return null;
  return { placedAt, seq: Number(m[2]) };
}

export interface ReplaySnapshot {
  data: Buffer;
  width: number;
  height: number;
  version: number;
  /** vreme snapshot-a u ms; 0 za praznu početnu sliku */
  takenAt: number;
  /** kursor za prvi potez posle snapshot-a */
  cursor: string;
}

/** replay crteža: početna slika iz snapshot-a i potezi iz moves_by_time (samo čitanje) */
@Injectable()
export class ReplayService {
  private readonly logger = new Logger('Replay');

  constructor(
    private readonly snapshots: SnapshotsService,
    private readonly reader: MovesReaderService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * od najstarijeg sačuvanog snapshot-a (pre njega nema početne slike) do poslednjeg upisanog
   * poteza; oba bez skeniranja tabele: snapshot-ovi su u jednoj particiji, a poslednji potez
   * se traži unazad po satnim particijama
   */
  async range(now = Date.now()): Promise<ReplayRange> {
    const oldest = await this.snapshots.oldest();
    if (!oldest) return { from: null, to: null };
    const latest = await this.snapshots.latest();
    const lastMove = await this.reader.latestMoveAt(now);
    const from = oldest.takenAt.getTime();
    const to = Math.max(from, latest?.takenAt.getTime() ?? from, lastMove ?? 0);
    return { from, to };
  }

  /** najnoviji snapshot sa taken_at <= at, ili prazna slika (kursor od početka sata `at`) */
  async snapshotAt(at: number): Promise<ReplaySnapshot> {
    const meta = await this.snapshots.latestBefore(new Date(at));
    if (meta) {
      const data = await this.snapshots.loadData(meta);
      if (data) {
        return {
          data,
          width: meta.width,
          height: meta.height,
          version: meta.canvasVersion,
          takenAt: meta.takenAt.getTime(),
          cursor: encodeMovesCursor(cursorAfterSnapshot(meta)),
        };
      }
      this.logger.warn(
        `snapshot v${meta.canvasVersion} je neupotrebljiv, šaljem praznu sliku`,
      );
    }
    const { width, height } = this.config.canvas;
    return {
      data: Buffer.alloc(width * height),
      width,
      height,
      version: 0,
      takenAt: 0,
      cursor: encodeMovesCursor({ placedAt: new Date(hourStart(at)), seq: -1 }),
    };
  }

  /**
   * jedna stranica poteza posle kursora, rastuće po (placed_at, seq). prelaz preko satnih
   * particija radi MovesReaderService; zahtev pregleda najviše REPLAY_SCAN_HOURS sati, pa kad
   * stranica nije puna a ima još sati do `now`, kursor pokazuje na početak sledećeg sata.
   * nextCursor je null tek kad su pročitani svi sati do `now`.
   */
  async moves(
    after: MovesCursor,
    limit: number,
    now = Date.now(),
  ): Promise<ReplayMovesPage> {
    const firstHour = hourStart(after.placedAt.getTime());
    const scanEnd = firstHour + REPLAY_SCAN_HOURS * HOUR_MS; // prvi sat koji se ne čita
    const until = new Date(Math.min(now, scanEnd - 1));
    const out: ReplayMove[] = [];
    let last: MovesCursor | null = null;

    for await (const page of this.reader.read(after, until, limit)) {
      for (const m of page) {
        out.push([m.placedAt.getTime(), m.x, m.y, m.color]);
        last = { placedAt: m.placedAt, seq: m.seq };
        if (out.length === limit) {
          return { moves: out, nextCursor: encodeMovesCursor(last) };
        }
      }
    }
    if (scanEnd <= now) {
      return {
        moves: out,
        nextCursor: encodeMovesCursor({ placedAt: new Date(scanEnd), seq: -1 }),
      };
    }
    return { moves: out, nextCursor: null };
  }
}
