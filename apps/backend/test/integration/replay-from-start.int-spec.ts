import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type {
  PublicUser,
  ReplayMove,
  ReplayMovesPage,
} from '@pixelboard/shared';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CanvasService } from '../../src/canvas/canvas.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../../src/config/config';
import { configureApp } from '../../src/configure-app';
import { LuaScriptsService } from '../../src/redis/lua-scripts.service';
import { RedisService } from '../../src/redis/redis.service';
import {
  SnapshotsService,
  isInitialSnapshot,
} from '../../src/snapshot/snapshots.service';
import { MoveWriter } from '../../src/worker/persister/move-writer';
import { PersisterService } from '../../src/worker/persister/persister.service';
import { parseXinfoGroups } from '../../src/worker/persister/stream-info';
import {
  SnapshotterService,
  lastGeneratedId,
} from '../../src/worker/snapshotter.service';
import { flushTestDb, sleep } from './helpers';
import { waitFor } from './persister.helpers';

const W = Number(process.env.CANVAS_WIDTH);
const H = Number(process.env.CANVAS_HEIGHT);
const admin = (): PublicUser => ({
  id: randomUUID(),
  username: 'adm',
  role: 'admin',
});
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** binarni odgovor (supertest ga inače ne skuplja u Buffer) */
const binary = (req: request.Test) =>
  req.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });

/** zahteva Redis (db 1) i Cassandru (keyspace pixelboard_test); briše sve što upiše */
describe('replay od početka crteža (integration)', () => {
  let app: INestApplication;
  let redis: RedisService;
  let cassandra: CassandraService;
  let snapshots: SnapshotsService;
  let persister: PersisterService;
  const http = () => request(app.getHttpServer() as App);

  const clearCassandra = async () => {
    for (const t of ['canvas_snapshots', 'moves_by_time', 'pixel_history']) {
      await cassandra.execute(`TRUNCATE ${t}`);
    }
  };

  /** persister je upisao sve poruke iz streama */
  const waitDrained = () =>
    waitFor(async () => {
      const raw = await redis.client.call('XINFO', 'STREAM', 'stream:moves');
      const group = parseXinfoGroups(
        await redis.client.call('XINFO', 'GROUPS', 'stream:moves'),
      )[0];
      return (
        group?.pending === 0 && group.lastDeliveredId === lastGeneratedId(raw)
      );
    }, 30_000);

  async function place(n: number): Promise<void> {
    const canvas = app.get(CanvasService);
    for (let i = 0; i < n; i++) {
      const [x, y, c] = [randomInt(0, W), randomInt(0, H), randomInt(1, 32)];
      expect((await canvas.placePixel(admin(), x, y, c)).ok).toBe(true);
    }
  }

  /** replay kao klijent: početna slika za `at`, pa sve stranice poteza (malim stranicama) */
  async function replay(at: number, until = Infinity) {
    const snap = await binary(
      http().get('/api/replay/snapshot').query({ at }),
    ).expect(200);
    const data = new Uint8Array(snap.body as Buffer);
    let cursor: string | null = snap.headers['x-replay-cursor'];
    const moves: ReplayMove[] = [];
    while (cursor) {
      const page = (
        await http()
          .get('/api/replay/moves')
          .query({ cursor, limit: 7 })
          .expect(200)
      ).body as ReplayMovesPage;
      moves.push(...page.moves);
      cursor = page.nextCursor;
    }
    for (let i = 1; i < moves.length; i++) {
      expect(moves[i][0]).toBeGreaterThanOrEqual(moves[i - 1][0]); // rastuće
    }
    for (const [ms, x, y, c] of moves) if (ms <= until) data[y * W + x] = c;
    return {
      data,
      snapshotAt: Number(snap.headers['x-snapshot-at']),
      moves: moves.length,
    };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    await app.get(RecoveryService).settled();
    redis = app.get(RedisService);
    cassandra = app.get(CassandraService);
    snapshots = app.get(SnapshotsService);

    // čisto stanje: bez snapshot-ova i poteza, pa oporavak pravi snapshot #0
    await clearCassandra();
    await flushTestDb(redis.client);
    const recovery = app.get(RecoveryService);
    for (
      let i = 0;
      i < 100 && (await redis.client.get('canvas:status')) !== 'ready';
      i++
    ) {
      await recovery.ensureReady();
      await sleep(50);
    }
    const config = app.get<AppConfig>(APP_CONFIG);
    persister = new PersisterService(redis, new MoveWriter(cassandra), config);
    persister.consumer = `rfs-${randomUUID().slice(0, 6)}`;
    await persister.start();
  });

  afterAll(async () => {
    await persister?.stop();
    await clearCassandra();
    await flushTestDb(redis.client);
    await app.close();
  });

  it('#0 ostaje posle retencije, range.from je #0, replay od početka = GET /canvas', async () => {
    const config = app.get<AppConfig>(APP_CONFIG);
    const snapshotter = new SnapshotterService(
      redis,
      snapshots,
      app.get(LuaScriptsService),
      {
        ...config,
        snapshot: { ...config.snapshot, keep: 2 },
      },
    );

    const initial = (await snapshots.list()).at(-1)!;
    expect(isInitialSnapshot(initial)).toBe(true);

    // 5 snapshot-ova uz retenciju 2: brišu se srednji, ali ne i #0
    for (let i = 0; i < 5; i++) {
      await place(15);
      await waitDrained();
      await sleep(5); // taken_at je ključ: dva snapshot-a ne smeju u isti ms
      expect(await snapshotter.takeSnapshot()).not.toBeNull();
    }
    await place(20); // potezi posle poslednjeg snapshot-a
    await waitDrained();

    const list = await snapshots.list();
    expect(list.map((s) => s.canvasVersion)).toEqual([75, 60, 0]);
    expect(list[2].snapshotId).toBe(initial.snapshotId);

    const range = (await http().get('/api/replay/range').expect(200)).body as {
      from: number;
      to: number;
    };
    expect(range.from).toBe(initial.takenAt.getTime());

    // od početka do kraja: identično platnu u Redisu
    const live = await binary(http().get('/api/canvas')).expect(200);
    const full = await replay(range.from);
    expect(full.snapshotAt).toBe(range.from);
    expect(full.moves).toBe(95);
    expect(sha(full.data)).toBe(sha(live.body as Buffer));
    expect(Buffer.from(full.data).equals(live.body as Buffer)).toBe(true);
  });

  it('premotavanje između #0 i najstarijeg preostalog snapshot-a: kreće od #0, bez rupe', async () => {
    const [newest, oldestKept, initial] = await snapshots.list();
    expect(isInitialSnapshot(initial)).toBe(true);

    // trenutak u kom je postojao obrisani snapshot: endpoint vraća #0
    const at = oldestKept.takenAt.getTime() - 1;
    const mid = await replay(at, oldestKept.takenAt.getTime());
    expect(mid.snapshotAt).toBe(initial.takenAt.getTime());

    // #0 + potezi do trenutka snapshot-a = taj snapshot (nijedan potez nije preskočen)
    const kept = await snapshots.loadData(oldestKept);
    expect(Buffer.from(mid.data).equals(kept!)).toBe(true);

    // isto i za najnoviji snapshot
    const toNewest = await replay(at, newest.takenAt.getTime());
    expect(
      Buffer.from(toNewest.data).equals((await snapshots.loadData(newest))!),
    ).toBe(true);
  });
});
