import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type {
  ClientToServerEvents,
  PublicUser,
  ServerToClientEvents,
  Zone,
  ZoneHistoryPage,
  ZoneReleasedPayload,
} from '@pixelboard/shared';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { APP_CONFIG, type AppConfig } from '../../src/config/config';
import { configureApp } from '../../src/configure-app';
import { LuaScriptsService } from '../../src/redis/lua-scripts.service';
import { RedisService } from '../../src/redis/redis.service';
import { executeAll } from '../../src/worker/persister/move-writer';
import { EventsPersisterService } from '../../src/worker/persister/events-persister.service';
import type { StreamEntry } from '../../src/worker/persister/stream-persister';
import { zoneEventStatements } from '../../src/worker/persister/zone-event';
import { ZoneSchedulerService } from '../../src/worker/zone-scheduler.service';
import {
  ZoneLocksService,
  monthOf,
  previousMonth,
} from '../../src/zone-locks/zone-locks.service';
import { flushTestDb, sleep } from './helpers';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

const MINUTE = 60_000;

/** zahteva Redis (db 1) i Cassandru (keyspace pixelboard_test); ZONE_MAX_AREA=100, ZONE_MAX_ACTIVE=3 */
describe('zone (integration)', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let redis: RedisService;
  let cassandra: CassandraService;
  let zones: ZoneLocksService;
  let config: AppConfig;
  const clients: Client[] = [];
  const usernames: string[] = [];

  const urlOf = (app: INestApplication) =>
    `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
  const http = () => request(appA.getHttpServer() as App);

  async function boot(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    return app;
  }

  async function login(): Promise<{ cookie: string; user: PublicUser }> {
    const username = `z_${randomBytes(5).toString('hex')}`;
    usernames.push(username);
    await http()
      .post('/api/auth/register')
      .send({ username, password: 'password-123' })
      .expect(201);
    const res = await http()
      .post('/api/auth/login')
      .send({ username, password: 'password-123' })
      .expect(200);
    const raw = res.headers['set-cookie'] as unknown as string[];
    return { cookie: raw[0].split(';')[0], user: res.body as PublicUser };
  }

  async function connect(
    app: INestApplication,
    cookie?: string,
  ): Promise<Client> {
    const socket: Client = io(urlOf(app), {
      extraHeaders: cookie ? { cookie } : {},
      transports: ['websocket'],
      reconnection: false,
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve());
      socket.once('connect_error', reject);
    });
    return socket;
  }

  /** prazan Redis i spremno platno; ensureReady ne čeka ako lock drži druga instanca */
  async function freshCanvas(): Promise<void> {
    await cassandra.execute('TRUNCATE zone_locks_active');
    await flushTestDb(redis.client);
    for (let i = 0; i < 100; i++) {
      await appA.get(RecoveryService).ensureReady();
      if ((await redis.client.get('canvas:status')) === 'ready') break;
      await sleep(50);
    }
    // bez cooldown-a, da test može više puta da boji
    await redis.client.hset('config:canvas', 'cooldown_ms', 0);
  }

  /** persister događaja kao u worker-u, ali pokretan ručno */
  function eventsPersister(): EventsPersisterService {
    const svc = new EventsPersisterService(redis, cassandra, config);
    svc.consumer = `t-${randomUUID().slice(0, 6)}`;
    return svc;
  }

  /** sve poruke iz stream:events posle zadatog ID-a */
  async function eventsAfter(id = '-'): Promise<StreamEntry[]> {
    const start = id === '-' ? '-' : `(${id}`;
    return await redis.client.xrange('stream:events', start, '+');
  }

  const field = (e: StreamEntry, name: string) => e[1][e[1].indexOf(name) + 1];

  const lockBody = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    durationMinutes = 1,
  ) => ({
    x1,
    y1,
    x2,
    y2,
    durationMinutes,
  });

  beforeAll(async () => {
    appA = await boot();
    appB = await boot();
    redis = appA.get(RedisService);
    cassandra = appA.get(CassandraService);
    zones = appA.get(ZoneLocksService);
    config = appA.get<AppConfig>(APP_CONFIG);
    await appA.get(RecoveryService).settled();
    await appB.get(RecoveryService).settled();
  });

  beforeEach(() => freshCanvas());

  afterAll(async () => {
    for (const c of clients) c.close();
    for (const name of usernames) {
      await cassandra.execute(
        'DELETE FROM users_by_username WHERE username_lower = ?',
        [name],
      );
    }
    await flushTestDb(redis.client);
    await appA.close();
    await appB.close();
  });

  describe('lock_zone.lua (kroz POST /api/zones)', () => {
    it('kreira zonu: hash, član zones:active u formatu place_pixel.lua, događaj u stream:events', async () => {
      const { cookie, user } = await login();
      const before = Date.now();
      const res = await http()
        .post('/api/zones')
        .set('Cookie', cookie)
        .send(lockBody(2, 3, 11, 12, 5))
        .expect(201);
      const zone = res.body as Zone;
      expect(zone).toMatchObject({
        ownerId: user.id,
        ownerName: user.username,
        x1: 2,
        y1: 3,
        x2: 11,
        y2: 12,
      });
      expect(zone.expiresAt - zone.lockedAt).toBe(5 * MINUTE);
      expect(zone.lockedAt).toBeGreaterThanOrEqual(before);

      const member = `${zone.id}|2|3|11|12|${user.id}`;
      expect(Number(await redis.client.zscore('zones:active', member))).toBe(
        zone.expiresAt,
      );
      const hash = await redis.client.hgetall(`zone:${zone.id}`);
      expect(hash).toMatchObject({
        ownerId: user.id,
        member,
        expiresAt: String(zone.expiresAt),
      });
      expect(await redis.client.pttl(`zone:${zone.id}`)).toBeGreaterThan(
        5 * MINUTE,
      );

      const [ev] = await eventsAfter();
      expect(field(ev, 'type')).toBe('zone_locked');
      expect(field(ev, 'zoneId')).toBe(zone.id);

      const active = (await http().get('/api/zones').expect(200))
        .body as Zone[];
      expect(active).toEqual([zone]);
    });

    it('preklapanje se odbija, a zona koja se samo dodiruje ivicom prolazi', async () => {
      const a = await login();
      const b = await login();
      const c = await login();
      await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(10, 10, 19, 19))
        .expect(201);
      const res = await http()
        .post('/api/zones')
        .set('Cookie', b.cookie)
        .send(lockBody(19, 19, 25, 25))
        .expect(409);
      expect(res.body).toMatchObject({ code: 'OVERLAP' });
      await http()
        .post('/api/zones')
        .set('Cookie', c.cookie)
        .send(lockBody(20, 10, 29, 19))
        .expect(201);
    });

    it('površina: tačno ZONE_MAX_AREA prolazi, jedan piksel više ne', async () => {
      const a = await login();
      const b = await login();
      const big = await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(0, 0, 10, 9)) // 11 x 10 = 110 > 100
        .expect(400);
      expect(big.body).toMatchObject({ code: 'TOO_LARGE' });
      await http()
        .post('/api/zones')
        .set('Cookie', b.cookie)
        .send(lockBody(0, 0, 9, 9))
        .expect(201); // 100
    });

    it('druga aktivna zona istog korisnika se odbija (USER_LIMIT)', async () => {
      const a = await login();
      await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(0, 0, 1, 1))
        .expect(201);
      const res = await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(30, 0, 31, 1))
        .expect(409);
      expect(res.body).toMatchObject({ code: 'USER_LIMIT' });
    });

    it('najviše ZONE_MAX_ACTIVE (3) zone ukupno', async () => {
      for (let i = 0; i < 3; i++) {
        const u = await login();
        await http()
          .post('/api/zones')
          .set('Cookie', u.cookie)
          .send(lockBody(i * 5, 0, i * 5 + 1, 1))
          .expect(201);
      }
      const fourth = await login();
      const res = await http()
        .post('/api/zones')
        .set('Cookie', fourth.cookie)
        .send(lockBody(40, 0, 41, 1))
        .expect(409);
      expect(res.body).toMatchObject({ code: 'TOTAL_LIMIT' });
    });

    it('granice: van platna i obrnute koordinate daju INVALID_COORDS, DTO odbija negativne i loše trajanje', async () => {
      const a = await login();
      for (const body of [
        lockBody(60, 0, 64, 1),
        lockBody(0, 30, 1, 32),
        lockBody(5, 5, 4, 6),
      ]) {
        const res = await http()
          .post('/api/zones')
          .set('Cookie', a.cookie)
          .send(body)
          .expect(400);
        expect(res.body).toMatchObject({ code: 'INVALID_COORDS' });
      }
      await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(-1, 0, 1, 1))
        .expect(400);
      await http()
        .post('/api/zones')
        .set('Cookie', a.cookie)
        .send(lockBody(0, 0, 1, 1, 7))
        .expect(400);
      expect(await redis.client.zcard('zones:active')).toBe(0);
    });

    it('gost ne može da zaključa zonu', async () => {
      await http()
        .post('/api/zones')
        .send(lockBody(0, 0, 1, 1))
        .expect(401);
    });
  });

  it('bojenje: tuđa zona daje ZONE_LOCKED sa id-em zone, vlasnik boji, van zone svi boje', async () => {
    const owner = await login();
    const other = await login();
    const zone = (
      await http()
        .post('/api/zones')
        .set('Cookie', owner.cookie)
        .send(lockBody(5, 5, 9, 9))
        .expect(201)
    ).body as Zone;

    const so = await connect(appA, owner.cookie);
    const sx = await connect(appB, other.cookie);
    expect(
      await sx.emitWithAck('pixel:place', { x: 7, y: 7, color: 3 }),
    ).toEqual({
      ok: false,
      error: 'ZONE_LOCKED',
      lockId: zone.id,
    });
    expect(
      (await so.emitWithAck('pixel:place', { x: 7, y: 7, color: 3 })).ok,
    ).toBe(true);
    expect(
      (await sx.emitWithAck('pixel:place', { x: 10, y: 7, color: 3 })).ok,
    ).toBe(true);
  });

  it('otključavanje: samo vlasnik (403 za druge), posle toga 404, a bojenje je slobodno', async () => {
    const owner = await login();
    const other = await login();
    const zone = (
      await http()
        .post('/api/zones')
        .set('Cookie', owner.cookie)
        .send(lockBody(0, 0, 4, 4))
        .expect(201)
    ).body as Zone;

    const forbidden = await http()
      .delete(`/api/zones/${zone.id}`)
      .set('Cookie', other.cookie)
      .expect(403);
    expect(forbidden.body).toMatchObject({ code: 'NOT_OWNER' });
    await http().delete(`/api/zones/${zone.id}`).expect(401);
    await http()
      .delete(`/api/zones/${zone.id}`)
      .set('Cookie', owner.cookie)
      .expect(204);
    await http()
      .delete(`/api/zones/${zone.id}`)
      .set('Cookie', owner.cookie)
      .expect(404);
    await http()
      .delete('/api/zones/nije-uuid')
      .set('Cookie', owner.cookie)
      .expect(400);

    expect(await redis.client.zcard('zones:active')).toBe(0);
    expect(await redis.client.exists(`zone:${zone.id}`)).toBe(0);
    const released = (await eventsAfter()).at(-1)!;
    expect(field(released, 'type')).toBe('zone_released');
    expect(field(released, 'reason')).toBe('manual');

    const sx = await connect(appA, other.cookie);
    expect(
      (await sx.emitWithAck('pixel:place', { x: 1, y: 1, color: 3 })).ok,
    ).toBe(true);
  });

  it('istek kroz scheduler: zona nestaje, događaj ima reason expired i releasedAt = expiresAt', async () => {
    const { user } = await login();
    const res = await zones.lock(user, { x1: 0, y1: 0, x2: 1, y2: 1 }, 150);
    if (!res.ok) throw new Error(res.error);
    const scheduler = new ZoneSchedulerService(
      redis,
      appA.get(LuaScriptsService),
      zones,
      config,
    );

    expect(await scheduler.tick()).toBe(0); // još nije istekla
    await sleep(200);
    expect(await scheduler.tick()).toBe(1);

    expect(await redis.client.zcard('zones:active')).toBe(0);
    expect(await redis.client.exists(`zone:${res.zone.id}`)).toBe(0);
    const ev = (await eventsAfter()).at(-1)!;
    expect(field(ev, 'type')).toBe('zone_released');
    expect(field(ev, 'reason')).toBe('expired');
    expect(field(ev, 'releasedAt')).toBe(String(res.zone.expiresAt));
    expect(await redis.client.exists('lock:zone-scheduler')).toBe(0); // lock oslobođen
  });

  it('scheduler ne radi dok lock drži druga instanca', async () => {
    const { user } = await login();
    await zones.lock(user, { x1: 0, y1: 0, x2: 1, y2: 1 }, 50);
    await sleep(100);
    await redis.client.set('lock:zone-scheduler', 'druga-instanca', 'PX', 5000);
    const scheduler = new ZoneSchedulerService(
      redis,
      appA.get(LuaScriptsService),
      zones,
      config,
    );
    expect(await scheduler.tick()).toBe(0);
    expect(await redis.client.zcard('zones:active')).toBe(1);
    expect(await redis.client.get('lock:zone-scheduler')).toBe(
      'druga-instanca',
    );
  });

  it('zone:locked i zone:released stižu klijentima na obe instance, tačno jednom', async () => {
    const owner = await login();
    const guestA = await connect(appA);
    const guestB = await connect(appB);
    const lockedB: Zone[] = [];
    const releasedB: ZoneReleasedPayload[] = [];
    guestB.on('zone:locked', (z) => lockedB.push(z));
    guestB.on('zone:released', (r) => releasedB.push(r));
    const onA = new Promise<Zone>((r) => guestA.once('zone:locked', r));

    const zone = (
      await http()
        .post('/api/zones')
        .set('Cookie', owner.cookie)
        .send(lockBody(1, 1, 3, 3))
        .expect(201)
    ).body as Zone;
    expect(await onA).toEqual(zone);

    const releasedA = new Promise<ZoneReleasedPayload>((r) =>
      guestA.once('zone:released', r),
    );
    await http()
      .delete(`/api/zones/${zone.id}`)
      .set('Cookie', owner.cookie)
      .expect(204);
    expect(await releasedA).toEqual({ id: zone.id, reason: 'manual' });

    await sleep(200);
    expect(lockedB).toEqual([zone]);
    expect(releasedB).toEqual([{ id: zone.id, reason: 'manual' }]);
  });

  describe('stream:events → persister → cassandra', () => {
    const byMonth = (zone: Zone) =>
      cassandra.execute(
        'SELECT owner_name, released_at, release_reason FROM zone_locks_by_month WHERE month = ? AND locked_at = ? AND zone_id = ?',
        [monthOf(zone.lockedAt), new Date(zone.lockedAt), zone.id],
      );
    const byOwner = (zone: Zone) =>
      cassandra.execute(
        'SELECT x1, release_reason FROM zone_locks_by_owner WHERE owner_id = ? AND locked_at = ? AND zone_id = ?',
        [zone.ownerId, new Date(zone.lockedAt), zone.id],
      );
    const activeRow = (zone: Zone) =>
      cassandra.execute(
        'SELECT owner_name, TTL(owner_name) AS ttl FROM zone_locks_active WHERE scope = ? AND zone_id = ?',
        ['main', zone.id],
      );

    it('zaključavanje upisuje sve tri tabele (aktivna sa TTL-om), ponovljena isporuka ne pravi duplikat', async () => {
      const { cookie } = await login();
      const zone = (
        await http()
          .post('/api/zones')
          .set('Cookie', cookie)
          .send(lockBody(0, 0, 2, 2, 5))
          .expect(201)
      ).body as Zone;
      const svc = eventsPersister();
      await svc.ensureGroup();
      const entries = await eventsAfter();
      await svc.processEntries(entries);
      await svc.processEntries(entries); // ponovljena isporuka

      expect((await byMonth(zone)).rows).toHaveLength(1);
      expect((await byMonth(zone)).first()).toMatchObject({
        owner_name: zone.ownerName,
        released_at: null,
      });
      expect((await byOwner(zone)).first()?.['x1']).toBe(0);
      const ttl = (await activeRow(zone)).first()?.['ttl'] as number;
      expect(ttl).toBeGreaterThan(5 * 60 - 10);
      expect(ttl).toBeLessThanOrEqual(5 * 60);
    });

    it('ručno otključavanje: UPDATE released_at i reason, red iz zone_locks_active se briše', async () => {
      const { cookie } = await login();
      const zone = (
        await http()
          .post('/api/zones')
          .set('Cookie', cookie)
          .send(lockBody(0, 0, 2, 2))
          .expect(201)
      ).body as Zone;
      const svc = eventsPersister();
      await svc.ensureGroup();
      const locked = await eventsAfter();
      await svc.processEntries(locked);
      expect((await activeRow(zone)).rows).toHaveLength(1);

      await http()
        .delete(`/api/zones/${zone.id}`)
        .set('Cookie', cookie)
        .expect(204);
      await svc.processEntries(await eventsAfter(locked.at(-1)![0]));

      expect((await activeRow(zone)).rows).toHaveLength(0);
      const row = (await byMonth(zone)).first();
      expect(row['release_reason']).toBe('manual');
      expect((row['released_at'] as Date).getTime()).toBeGreaterThanOrEqual(
        zone.lockedAt,
      );
      expect((await byOwner(zone)).first()?.['release_reason']).toBe('manual');
    });

    it('admin otključava tuđu zonu: razlog je admin u streamu i u istoriji', async () => {
      const owner = await login();
      // admina je upisao AdminSeedService pri startu aplikacije
      const adminLogin = await http()
        .post('/api/auth/login')
        .send({
          username: config.admin.username,
          password: config.admin.password,
        })
        .expect(200);
      const adminCookie = (
        adminLogin.headers['set-cookie'] as unknown as string[]
      )[0].split(';')[0];
      const zone = (
        await http()
          .post('/api/zones')
          .set('Cookie', owner.cookie)
          .send(lockBody(0, 0, 2, 2))
          .expect(201)
      ).body as Zone;

      await http()
        .delete(`/api/zones/${zone.id}`)
        .set('Cookie', adminCookie)
        .expect(204);

      expect(await redis.client.exists(`zone:${zone.id}`)).toBe(0);
      const events = await eventsAfter();
      expect(field(events.at(-1)!, 'reason')).toBe('admin');

      const svc = eventsPersister();
      await svc.ensureGroup();
      await svc.processEntries(events);
      expect((await byMonth(zone)).first()?.['release_reason']).toBe('admin');
      expect((await byOwner(zone)).first()?.['release_reason']).toBe('admin');
    });

    it('zaključavanje i otključavanje u istom batch-u: aktivna zona se ne upisuje', async () => {
      const { cookie } = await login();
      const zone = (
        await http()
          .post('/api/zones')
          .set('Cookie', cookie)
          .send(lockBody(0, 0, 2, 2))
          .expect(201)
      ).body as Zone;
      await http()
        .delete(`/api/zones/${zone.id}`)
        .set('Cookie', cookie)
        .expect(204);
      const svc = eventsPersister();
      await svc.ensureGroup();
      await svc.processEntries(await eventsAfter());
      expect((await activeRow(zone)).rows).toHaveLength(0);
      expect((await byMonth(zone)).first()?.['release_reason']).toBe('manual');
    });

    it('persister pokrenut kao u worker-u čita stream, potvrđuje i ne ostavlja pending', async () => {
      const { cookie } = await login();
      const zone = (
        await http()
          .post('/api/zones')
          .set('Cookie', cookie)
          .send(lockBody(0, 0, 2, 2))
          .expect(201)
      ).body as Zone;
      const svc = eventsPersister();
      await svc.start();
      try {
        for (
          let i = 0;
          i < 100 && (await activeRow(zone)).rows.length === 0;
          i++
        )
          await sleep(50);
        expect((await activeRow(zone)).rows).toHaveLength(1);
        await sleep(100);
        const pending = (await redis.client.call(
          'XPENDING',
          'stream:events',
          'persisters',
        )) as [number];
        expect(Number(pending[0])).toBe(0);
      } finally {
        await svc.stop();
      }
    });
  });

  it('obnova posle brisanja Redisa: aktivne zone se vraćaju iz zone_locks_active, istekle ne', async () => {
    const owner = await login();
    const zone = (
      await http()
        .post('/api/zones')
        .set('Cookie', owner.cookie)
        .send(lockBody(20, 20, 24, 24, 10))
        .expect(201)
    ).body as Zone;
    const svc = eventsPersister();
    await svc.ensureGroup();
    await svc.processEntries(await eventsAfter());
    // istekla zona čiji red još nije nestao (TTL kasni)
    const stale = randomUUID();
    await cassandra.execute(
      'INSERT INTO zone_locks_active (scope, zone_id, owner_id, owner_name, x1, y1, x2, y2, locked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) USING TTL 600',
      [
        'main',
        stale,
        randomUUID(),
        'stari',
        0,
        0,
        1,
        1,
        new Date(Date.now() - 2 * MINUTE),
        new Date(Date.now() - MINUTE),
      ],
    );

    // gubitak Redisa
    await flushTestDb(redis.client);
    for (
      let i = 0;
      i < 100 && (await redis.client.get('canvas:status')) !== 'ready';
      i++
    ) {
      await appA.get(RecoveryService).ensureReady();
      await sleep(50);
    }
    await redis.client.hset('config:canvas', 'cooldown_ms', 0);

    expect(await redis.client.zrange('zones:active', 0, -1)).toEqual([
      `${zone.id}|20|20|24|24|${owner.user.id}`,
    ]);
    expect(await redis.client.hgetall(`zone:${zone.id}`)).toMatchObject({
      ownerName: owner.user.username,
      expiresAt: String(zone.expiresAt),
    });
    expect((await http().get('/api/zones').expect(200)).body).toEqual([zone]);

    // sesije su bile u Redisu, pa se drugi korisnik prijavljuje posle gubitka
    const other = await login();
    const sx = await connect(appA, other.cookie);
    expect(
      await sx.emitWithAck('pixel:place', { x: 22, y: 22, color: 1 }),
    ).toMatchObject({
      ok: false,
      error: 'ZONE_LOCKED',
    });
  });

  describe('GET /api/zones/history', () => {
    const now = Date.now();
    const thisMonth = monthOf(now);
    const lastMonth = previousMonth(thisMonth);
    /** početak prošlog meseca + i minuta (UTC) */
    const inLastMonth = (i: number) =>
      Date.parse(`${lastMonth}-01T00:00:00Z`) + i * MINUTE;

    async function seed(
      ownerId: string,
      lockedAt: number,
      i: number,
    ): Promise<void> {
      const failed = await executeAll(
        cassandra.client,
        zoneEventStatements(
          {
            type: 'zone_locked',
            zoneId: randomUUID(),
            ownerId,
            ownerName: `o${i}`,
            x1: i,
            y1: 0,
            x2: i,
            y2: 0,
            lockedAt: new Date(lockedAt),
            expiresAt: new Date(lockedAt + MINUTE),
          },
          now,
          true,
        ),
      );
      if (failed.length > 0) throw failed[0].error;
    }

    it('od najnovije, stranice po 20 kroz mesece, pa kraj', async () => {
      await cassandra.execute('TRUNCATE zone_locks_by_month');
      const owner = randomUUID();
      // 22 u ovom mesecu (najnovija prva: i = 0), 3 u prošlom
      for (let i = 0; i < 22; i++) await seed(owner, now - (i + 1) * 1000, i);
      for (let i = 0; i < 3; i++)
        await seed(owner, inLastMonth(10 - i), 22 + i);

      const p1 = (await http().get('/api/zones/history').expect(200))
        .body as ZoneHistoryPage;
      expect(p1.items).toHaveLength(20);
      expect(p1.items.map((z) => z.ownerName)).toEqual(
        Array.from({ length: 20 }, (_, i) => `o${i}`),
      );
      expect(p1.nextCursor).toEqual(expect.any(String));

      const p2 = (
        await http()
          .get('/api/zones/history')
          .query({ cursor: p1.nextCursor })
          .expect(200)
      ).body as ZoneHistoryPage;
      expect(p2.items.map((z) => z.ownerName)).toEqual([
        'o20',
        'o21',
        'o22',
        'o23',
        'o24',
      ]);
      expect(p2.items[0]).toMatchObject({
        releasedAt: null,
        releaseReason: null,
      });

      // ostatak (10 starijih meseci) je prazan
      let cursor = p2.nextCursor;
      while (cursor) {
        const p = (
          await http().get('/api/zones/history').query({ cursor }).expect(200)
        ).body as ZoneHistoryPage;
        expect(p.items).toEqual([]);
        cursor = p.nextCursor;
      }
    });

    it('mine=true: samo zone prijavljenog korisnika, gost dobija 401', async () => {
      const me = await login();
      const someone = randomUUID();
      await seed(me.user.id, now - 3000, 1);
      await seed(someone, now - 2000, 2);
      await seed(me.user.id, now - 1000, 3);

      await http()
        .get('/api/zones/history')
        .query({ mine: 'true' })
        .expect(401);
      const res = (
        await http()
          .get('/api/zones/history')
          .query({ mine: 'true' })
          .set('Cookie', me.cookie)
          .expect(200)
      ).body as ZoneHistoryPage;
      expect(res.items.map((z) => z.ownerName)).toEqual(['o3', 'o1']);
      expect(res.nextCursor).toBeNull();
    });

    it('neispravan kursor daje 400', async () => {
      await http()
        .get('/api/zones/history')
        .query({ cursor: 'nije-kursor' })
        .expect(400);
      const bad = Buffer.from(
        JSON.stringify({ m: thisMonth, p: 'abcdef' }),
      ).toString('base64url');
      await http().get('/api/zones/history').query({ cursor: bad }).expect(400);
    });
  });
});
