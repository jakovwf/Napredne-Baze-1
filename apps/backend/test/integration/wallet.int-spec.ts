import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CanvasService } from '../../src/canvas/canvas.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { configureApp } from '../../src/configure-app';
import { RedisKeys } from '../../src/redis/keys';
import { RedisService } from '../../src/redis/redis.service';
import { parseMove } from '../../src/worker/persister/move-record';
import {
  MoveWriter,
  walletStatements,
  executeAll,
} from '../../src/worker/persister/move-writer';
import { flushTestDb } from './helpers';

const limits = {
  width: Number(process.env.CANVAS_WIDTH),
  height: Number(process.env.CANVAS_HEIGHT),
  colors: 32,
};

/** zahteva Redis (db 1) i Cassandru (keyspace pixelboard_test) */
describe('krediti i heat (integration)', () => {
  let app: INestApplication;
  let redis: RedisService;
  let cassandra: CassandraService;
  let canvas: CanvasService;
  let recovery: RecoveryService;

  const user = (role: 'user' | 'admin' = 'user') => ({
    id: randomUUID(),
    username: `w_${randomBytes(4).toString('hex')}`,
    role,
  });

  const balanceOf = async (uid: string) =>
    redis.client.hget(RedisKeys.walletBalances(), uid);

  const heatOf = async (cell: string) =>
    Number((await redis.client.hget(RedisKeys.heatCells(), cell)) ?? 0);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    redis = app.get(RedisService);
    cassandra = app.get(CassandraService);
    canvas = app.get(CanvasService);
    recovery = app.get(RecoveryService);
  });

  beforeEach(async () => {
    await recovery.settled();
    await flushTestDb(redis.client);
    await recovery.ensureReady();
  });

  afterAll(async () => {
    await flushTestDb(redis.client);
    await app.close();
  });

  it('potez donosi kredit i uvećava heat ćelije; odbijen potez ne menja ništa', async () => {
    const u = user();
    const before = await heatOf('1:0');

    const first = await canvas.placePixel(u, 12, 3, 1);
    expect(first).toMatchObject({ ok: true, balance: 501 });
    // drugi potez odmah: cooldown
    expect(await canvas.placePixel(u, 13, 3, 1)).toMatchObject({
      ok: false,
      error: 'COOLDOWN',
    });

    expect(await balanceOf(u.id)).toBe('501');
    expect(await heatOf('1:0')).toBe(before + 1);
  });

  it('admin ne zarađuje, ali njegov potez ulazi u heat', async () => {
    const admin = user('admin');
    const before = await heatOf('0:0');
    const res = await canvas.placePixel(admin, 1, 1, 1);
    expect(res.ok).toBe(true);
    expect(res).not.toHaveProperty('balance');
    expect(await balanceOf(admin.id)).toBeNull();
    expect(await heatOf('0:0')).toBe(before + 1);
  });

  it('GET /api/wallet: gost 401, novi korisnik ima početne kredite', async () => {
    const http = () => request(app.getHttpServer() as App);
    await http().get('/api/wallet').expect(401);

    const username = `w_${randomBytes(5).toString('hex')}`;
    await http()
      .post('/api/auth/register')
      .send({ username, password: 'password-123' })
      .expect(201);
    const login = await http()
      .post('/api/auth/login')
      .send({ username, password: 'password-123' })
      .expect(200);
    const cookie = (
      login.headers['set-cookie'] as unknown as string[]
    )[0].split(';')[0];

    const res = await http()
      .get('/api/wallet')
      .set('Cookie', cookie)
      .expect(200);
    expect(res.body).toEqual({ balance: 500 });
    await cassandra.execute(
      'DELETE FROM users_by_username WHERE username_lower = ?',
      [username],
    );
  });

  it('starije stanje koje stigne kasnije ne pregazi novije u Cassandri', async () => {
    const uid = randomUUID();
    const move = (id: string, bal: number) =>
      parseMove(
        id,
        ['uid', uid, 'u', 'a', 'x', '0', 'y', '0', 'c', '1', 'bal', `${bal}`],
        limits,
      );
    const now = Date.now();
    await executeAll(
      cassandra.client,
      walletStatements([move(`${now}-0`, 600)]),
    );
    await executeAll(
      cassandra.client,
      walletStatements([move(`${now - 1000}-0`, 550)]),
    );

    const res = await cassandra.execute(
      "SELECT balance FROM wallets WHERE scope = 'main' AND user_id = ?",
      [uid],
    );
    expect(res.first()?.['balance']).toBe(600);
  });

  it('posle gubitka Redisa krediti i heat se vraćaju iz Cassandre', async () => {
    const uid = randomUUID();
    const move = parseMove(
      `${Date.now()}-0`,
      ['uid', uid, 'u', 'a', 'x', '25', 'y', '5', 'c', '1', 'bal', '777'],
      limits,
    );
    const writer = new MoveWriter(cassandra);
    await writer.writeFacts([move]);
    await cassandra.client.execute(
      'UPDATE heatmap_total SET moves = moves + 1 WHERE grid = ? AND cell_x = ? AND cell_y = ?',
      ['10x10', 2, 0],
      { prepare: true },
    );

    await flushTestDb(redis.client);
    await recovery.ensureReady();

    expect(await balanceOf(uid)).toBe('777');
    expect(await heatOf('2:0')).toBeGreaterThanOrEqual(1);

    // potez se briše da ga oporavak u drugim testovima ne bi ponovio na platnu
    await cassandra.execute(
      'DELETE FROM moves_by_time WHERE bucket = ? AND placed_at = ? AND seq = ?',
      [move.bucket, move.placedAt, move.seq],
    );
    await cassandra.execute(
      'DELETE FROM pixel_history WHERE x = ? AND y = ? AND placed_at = ? AND seq = ?',
      [move.x, move.y, move.placedAt, move.seq],
    );
  });
});
