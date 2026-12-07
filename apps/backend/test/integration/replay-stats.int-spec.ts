import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PALETTE,
  type ActivityResponse,
  type ColorUsageResponse,
  type HeatmapResponse,
  type ReplayMove,
  type ReplayMovesPage,
} from '@pixelboard/shared';
import { types } from 'cassandra-driver';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { configureApp } from '../../src/configure-app';
import { bucketOf } from '../../src/snapshot/moves-reader.service';

const W = Number(process.env.CANVAS_WIDTH);
const H = Number(process.env.CANVAS_HEIGHT);
const HOUR = 3_600_000;

/** zahteva Cassandru (keyspace pixelboard_test); briše sve što upiše */
describe('replay i statistika (integration)', () => {
  let app: INestApplication;
  let cassandra: CassandraService;
  const http = () => request(app.getHttpServer() as App);
  /** početak sata pre 3 h: potezi u testu su u tom i sledećem satu */
  const base = Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR;

  const clearReplay = async () => {
    await cassandra.execute('TRUNCATE canvas_snapshots');
    await cassandra.execute('TRUNCATE moves_by_time');
  };

  const insertSnapshot = (
    takenAt: number,
    version: number,
    lastStreamId: string,
    fill: number,
  ) =>
    cassandra.execute(
      `INSERT INTO canvas_snapshots
         (scope, taken_at, snapshot_id, canvas_version, last_stream_id, width, height, data)
       VALUES ('main', ?, ?, ?, ?, ?, ?, ?)`,
      [
        new Date(takenAt),
        types.Uuid.random(),
        types.Long.fromNumber(version),
        lastStreamId,
        W,
        H,
        Buffer.alloc(W * H, fill),
      ],
    );

  const insertMove = ([ms, x, y, color]: ReplayMove, seq = 0) =>
    cassandra.execute(
      'INSERT INTO moves_by_time (bucket, placed_at, seq, x, y, color, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [bucketOf(new Date(ms)), new Date(ms), seq, x, y, color, randomUUID()],
    );

  /** sve stranice od from (ili kursora) do kraja */
  async function readAll(
    query: Record<string, string | number>,
  ): Promise<{ moves: ReplayMove[]; pages: number }> {
    const moves: ReplayMove[] = [];
    let q = query;
    for (let pages = 1; pages < 50; pages++) {
      const page = (await http().get('/api/replay/moves').query(q).expect(200))
        .body as ReplayMovesPage;
      moves.push(...page.moves);
      if (page.nextCursor === null) return { moves, pages };
      q = { cursor: page.nextCursor, limit: query.limit ?? 2000 };
    }
    throw new Error('previše stranica');
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    await app.get(RecoveryService).settled();
    cassandra = app.get(CassandraService);
  });

  afterAll(async () => {
    await clearReplay();
    await cassandra.execute('TRUNCATE heatmap_total');
    for (const day of ['2001-01-01', '2001-01-02']) {
      await cassandra.execute('DELETE FROM activity_by_hour WHERE day = ?', [
        day,
      ]);
      await cassandra.execute('DELETE FROM color_usage_daily WHERE day = ?', [
        day,
      ]);
    }
    await app.close();
  });

  describe('GET /api/replay/range i /snapshot', () => {
    beforeEach(clearReplay);

    it('bez podataka: range je null, snapshot je prazna slika sa kursorom od početka sata', async () => {
      expect((await http().get('/api/replay/range').expect(200)).body).toEqual({
        from: null,
        to: null,
      });
      const at = base + 25 * 60_000;
      const res = await http()
        .get('/api/replay/snapshot')
        .query({ at })
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['x-snapshot-at']).toBe('0');
      expect(res.headers['x-canvas-width']).toBe(String(W));
      expect(res.headers['x-canvas-height']).toBe(String(H));
      expect(res.headers['x-replay-cursor']).toBe(`${base}.-1`);
      expect((res.body as Buffer).equals(Buffer.alloc(W * H))).toBe(true);
    });

    it('bira najnoviji snapshot sa vremenom <= at; range ide od najstarijeg do poslednjeg poteza', async () => {
      await insertSnapshot(base, 0, '0-0', 0);
      await insertSnapshot(base + 10 * 60_000, 7, `${base + 9 * 60_000}-3`, 5);
      await insertSnapshot(base + 20 * 60_000, 9, `${base + 19 * 60_000}-0`, 6);
      await insertMove([base + 90 * 60_000, 1, 1, 2]);

      const snap = (at: number) =>
        http()
          .get('/api/replay/snapshot')
          .query({ at })
          .buffer(true)
          .parse((r, cb) => {
            const chunks: Buffer[] = [];
            r.on('data', (c: Buffer) => chunks.push(c));
            r.on('end', () => cb(null, Buffer.concat(chunks)));
          })
          .expect(200);

      const mid = await snap(base + 15 * 60_000);
      expect(mid.headers['x-snapshot-at']).toBe(String(base + 10 * 60_000));
      expect(mid.headers['x-canvas-version']).toBe('7');
      expect(mid.headers['x-replay-cursor']).toBe(`${base + 9 * 60_000}.3`);
      expect((mid.body as Buffer)[0]).toBe(5);

      // tačno u trenutku snapshot-a
      expect((await snap(base + 20 * 60_000)).headers['x-canvas-version']).toBe(
        '9',
      );
      // snapshot #0 ('0-0'): kursor od početka sata
      expect((await snap(base + 60_000)).headers['x-replay-cursor']).toBe(
        `${base}.-1`,
      );
      // pre najstarijeg snapshot-a: prazna slika
      const before = await snap(base - 60_000);
      expect(before.headers['x-snapshot-at']).toBe('0');
      expect((before.body as Buffer).every((b) => b === 0)).toBe(true);

      expect((await http().get('/api/replay/range').expect(200)).body).toEqual({
        from: base,
        to: base + 90 * 60_000,
      });
    });

    it('validacija at', async () => {
      await http().get('/api/replay/snapshot').expect(400);
      await http()
        .get('/api/replay/snapshot')
        .query({ at: 'juče' })
        .expect(400);
      await http().get('/api/replay/snapshot').query({ at: -1 }).expect(400);
    });
  });

  describe('GET /api/replay/moves', () => {
    // 4 poteza u satu `base` (dva u istom ms), 3 u sledećem satu
    const moves: [ReplayMove, number][] = [
      [[base + 1_000, 0, 0, 1], 0],
      [[base + 2_000, 1, 0, 2], 0],
      [[base + 2_000, 2, 0, 3], 1],
      [[base + HOUR - 1, 3, 0, 4], 0],
      [[base + HOUR, 4, 0, 5], 0],
      [[base + HOUR + 5_000, 5, 0, 6], 0],
      [[base + HOUR + 6_000, 6, 0, 7], 0],
    ];
    const all = moves.map(([m]) => m);

    beforeAll(async () => {
      await clearReplay();
      for (const [m, seq] of moves) await insertMove(m, seq);
    });

    it('rastući redosled, kompaktan oblik [ms, x, y, boja], kraj je nextCursor null', async () => {
      const page = (
        await http().get('/api/replay/moves').query({ from: base }).expect(200)
      ).body as ReplayMovesPage;
      expect(page).toEqual({ moves: all, nextCursor: null });
    });

    it('straničenje preko granice sata: limit 3 daje iste poteze, bez gubitka i duplikata', async () => {
      const first = (
        await http()
          .get('/api/replay/moves')
          .query({ from: base, limit: 3 })
          .expect(200)
      ).body as ReplayMovesPage;
      expect(first.moves).toEqual(all.slice(0, 3));
      // poslednji potez stranice je drugi sa istim ms (seq 1)
      expect(first.nextCursor).toBe(`${base + 2_000}.1`);

      const { moves: got, pages } = await readAll({ from: base, limit: 3 });
      expect(got).toEqual(all);
      expect(pages).toBe(3);
    });

    it('from usred sata uključuje potez u tom ms; kursor isključuje svoj potez', async () => {
      const fromMid = (
        await http()
          .get('/api/replay/moves')
          .query({ from: base + 2_000 })
          .expect(200)
      ).body as ReplayMovesPage;
      expect(fromMid.moves).toEqual(all.slice(1));
      const afterCursor = (
        await http()
          .get('/api/replay/moves')
          .query({ cursor: `${base + 2_000}.0` })
          .expect(200)
      ).body as ReplayMovesPage;
      expect(afterCursor.moves).toEqual(all.slice(2));
    });

    it('dug prazan period: zahtev čita najviše 24 sata i vraća kursor za sledeći sat', async () => {
      const from = base - 30 * HOUR;
      const first = (
        await http().get('/api/replay/moves').query({ from }).expect(200)
      ).body as ReplayMovesPage;
      expect(first).toEqual({
        moves: [],
        nextCursor: `${from + 24 * HOUR}.-1`,
      });
      expect((await readAll({ from })).moves).toEqual(all);
    });

    it('validacija: limit, from i cursor', async () => {
      await http()
        .get('/api/replay/moves')
        .query({ from: base, limit: 5001 })
        .expect(400);
      await http()
        .get('/api/replay/moves')
        .query({ from: base, limit: 0 })
        .expect(400);
      await http().get('/api/replay/moves').expect(400);
      await http()
        .get('/api/replay/moves')
        .query({ cursor: 'abc' })
        .expect(400);
      await http()
        .get('/api/replay/moves')
        .query({ cursor: '12.-2' })
        .expect(400);
      const max = (
        await http()
          .get('/api/replay/moves')
          .query({ from: base, limit: 5000 })
          .expect(200)
      ).body as ReplayMovesPage;
      expect(max.moves).toHaveLength(all.length);
    });
  });

  describe('GET /api/stats', () => {
    const counter = (query: string, n: number, params: unknown[]) =>
      cassandra.execute(query, [types.Long.fromNumber(n), ...params]);

    beforeAll(async () => {
      await cassandra.execute('TRUNCATE heatmap_total');
      const heat =
        'UPDATE heatmap_total SET moves = moves + ? WHERE grid = ? AND cell_x = ? AND cell_y = ?';
      await counter(heat, 4, ['10x10', 0, 0]);
      await counter(heat, 9, ['10x10', 6, 3]);
      await counter(heat, 99, ['10x10', 50, 0]); // van platna (64×32 → mreža 7×4)
      await counter(heat, 1, ['5x5', 1, 1]); // druga mreža, druga particija

      const act =
        'UPDATE activity_by_hour SET moves = moves + ? WHERE day = ? AND hour = ?';
      await counter(act, 3, ['2001-01-01', 0]);
      await counter(act, 5, ['2001-01-01', 23]);
      await counter(act, 7, ['2001-01-02', 0]);
      await counter(act, 11, ['2001-01-02', 2]);

      const col =
        'UPDATE color_usage_daily SET uses = uses + ? WHERE day = ? AND color = ?';
      await counter(col, 6, ['2001-01-01', 0]);
      await counter(col, 2, ['2001-01-01', 5]);
      await counter(col, 8, ['2001-01-02', 5]);
    });

    it('heatmap: cela mreža iz jedne particije, 0 za prazne ćelije, max', async () => {
      const res = (await http().get('/api/stats/heatmap').expect(200))
        .body as HeatmapResponse;
      expect(res).toMatchObject({ cellSize: 10, cols: 7, rows: 4, max: 9 });
      expect(res.cells).toHaveLength(28);
      expect(res.cells[0]).toBe(4);
      expect(res.cells[3 * 7 + 6]).toBe(9);
      expect(res.cells.reduce((a, b) => a + b, 0)).toBe(13);
    });

    it('activity: jedan red po satu kroz dva dana, 0 za sate bez poteza', async () => {
      const from = Date.parse('2001-01-01T22:00:00Z');
      const to = Date.parse('2001-01-02T02:30:00Z');
      const res = (
        await http().get('/api/stats/activity').query({ from, to }).expect(200)
      ).body as ActivityResponse;
      expect(res.from).toBe(from);
      expect(res.to).toBe(to);
      expect(res.hours).toEqual([
        { hour: from, moves: 0 },
        { hour: from + HOUR, moves: 5 },
        { hour: from + 2 * HOUR, moves: 7 },
        { hour: from + 3 * HOUR, moves: 0 },
        { hour: from + 4 * HOUR, moves: 11 },
      ]);
    });

    it('activity: podrazumevano poslednja 24 h; validacija opsega', async () => {
      const res = (await http().get('/api/stats/activity').expect(200))
        .body as ActivityResponse;
      expect(res.to - res.from).toBe(24 * HOUR);
      expect(res.hours).toHaveLength(25);
      const t = Date.parse('2001-01-02T00:00:00Z');
      await http()
        .get('/api/stats/activity')
        .query({ from: t, to: t })
        .expect(400);
      await http()
        .get('/api/stats/activity')
        .query({ from: t - 7 * 24 * HOUR - 1, to: t })
        .expect(400);
      await http()
        .get('/api/stats/activity')
        .query({ from: t - 7 * 24 * HOUR, to: t })
        .expect(200);
      await http().get('/api/stats/activity').query({ from: 'x' }).expect(400);
    });

    it('colors: sve boje palete, 0 za neupotrebljene; podrazumevano danas', async () => {
      const res = (
        await http()
          .get('/api/stats/colors')
          .query({ day: '2001-01-01' })
          .expect(200)
      ).body as ColorUsageResponse;
      const expected = new Array<number>(PALETTE.length).fill(0);
      expected[0] = 6;
      expected[5] = 2;
      expect(res).toEqual({ day: '2001-01-01', uses: expected });

      const today = (await http().get('/api/stats/colors').expect(200))
        .body as ColorUsageResponse;
      expect(today.day).toBe(new Date().toISOString().slice(0, 10));
      expect(today.uses).toHaveLength(PALETTE.length);
    });

    it('colors: neispravan dan daje 400', async () => {
      for (const day of ['2001-1-1', '2001-02-30', 'danas', '2001-13-01']) {
        await http().get('/api/stats/colors').query({ day }).expect(400);
      }
    });
  });
});
