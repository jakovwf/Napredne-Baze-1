import { Inject, Injectable } from '@nestjs/common';
import {
  HEATMAP_CELL_SIZE,
  HEATMAP_GRID,
  PALETTE,
  heatmapCells,
  type ActivityResponse,
  type ColorUsageResponse,
  type HeatmapResponse,
} from '@pixelboard/shared';
import { types } from 'cassandra-driver';
import { CassandraService } from '../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { HOUR_MS, hourStart } from '../snapshot/moves-reader.service';

const DAY_MS = 24 * HOUR_MS;

/** counter kolona (Long) u broj */
const count = (v: unknown): number =>
  v instanceof types.Long ? v.toNumber() : Number(v ?? 0);

/** 'YYYY-MM-DD' (UTC) za ms */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** dani (UTC) koje dodiruje opseg [from, to] */
export function daysBetween(from: number, to: number): string[] {
  const out: string[] = [];
  for (let d = Math.floor(from / DAY_MS) * DAY_MS; d <= to; d += DAY_MS)
    out.push(dayOf(d));
  return out;
}

/** statistika iz counter tabela koje puni persister (samo čitanje) */
@Injectable()
export class StatsService {
  constructor(
    private readonly db: CassandraService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * heatmap_total je već agregiran po ćelijama 10×10 i cela mreža je jedna particija (grid),
   * pa je ovo jedan upit nad jednom particijom (900 redova za 300×300), bez skeniranja tabele
   */
  async heatmap(): Promise<HeatmapResponse> {
    const cols = heatmapCells(this.config.canvas.width);
    const rows = heatmapCells(this.config.canvas.height);
    const cells = new Array<number>(cols * rows).fill(0);
    let max = 0;
    let pageState: string | undefined;
    do {
      const res = await this.db.client.execute(
        'SELECT cell_x, cell_y, moves FROM heatmap_total WHERE grid = ?',
        [HEATMAP_GRID],
        { prepare: true, fetchSize: 5000, pageState },
      );
      for (const r of res.rows) {
        const cx = r['cell_x'] as number;
        const cy = r['cell_y'] as number;
        if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) continue;
        const n = count(r['moves']);
        cells[cy * cols + cx] = n;
        if (n > max) max = n;
      }
      pageState = res.pageState ?? undefined;
    } while (pageState);
    return { cellSize: HEATMAP_CELL_SIZE, cols, rows, cells, max };
  }

  /** potezi po satu u [from, to]; jedna particija po danu (najviše 8 za opseg od 7 dana) */
  async activity(from: number, to: number): Promise<ActivityResponse> {
    const byHour = new Map<number, number>();
    await Promise.all(
      daysBetween(from, to).map(async (day) => {
        const res = await this.db.execute(
          'SELECT hour, moves FROM activity_by_hour WHERE day = ?',
          [types.LocalDate.fromString(day)],
        );
        const dayStart = Date.parse(`${day}T00:00:00Z`);
        for (const r of res.rows) {
          byHour.set(
            dayStart + (r['hour'] as number) * HOUR_MS,
            count(r['moves']),
          );
        }
      }),
    );
    const hours: ActivityResponse['hours'] = [];
    for (let h = hourStart(from); h <= to; h += HOUR_MS) {
      hours.push({ hour: h, moves: byHour.get(h) ?? 0 });
    }
    return { from, to, hours };
  }

  /** upotreba boja za dan; 0 za boje bez upisa */
  async colors(day: string): Promise<ColorUsageResponse> {
    const uses = new Array<number>(PALETTE.length).fill(0);
    const res = await this.db.execute(
      'SELECT color, uses FROM color_usage_daily WHERE day = ?',
      [types.LocalDate.fromString(day)],
    );
    for (const r of res.rows) {
      const c = r['color'] as number;
      if (c >= 0 && c < uses.length) uses[c] = count(r['uses']);
    }
    return { day, uses };
  }
}
