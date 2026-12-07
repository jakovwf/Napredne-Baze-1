import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  CHAT_MAX_LENGTH,
  PRESENCE_WINDOW_MS,
  type ChatMessagePayload,
  type ClientToServerEvents,
  type PublicUser,
  type ServerToClientEvents,
} from '@pixelboard/shared';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { configureApp } from '../../src/configure-app';
import { PresenceGateway } from '../../src/presence/presence.gateway';
import { RedisService } from '../../src/redis/redis.service';
import { flushTestDb, sleep } from './helpers';

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

/** zahteva pokrenute Redis i Cassandru; koristi Redis db 1 (vidi setup-int-env.ts) */
describe('chat i online status (integration)', () => {
  let appA: INestApplication;
  let appB: INestApplication;
  let redis: RedisService;
  let cassandra: CassandraService;
  const clients: Client[] = [];
  const usernames: string[] = [];

  const urlOf = (app: INestApplication) =>
    `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;

  async function boot(): Promise<INestApplication> {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    return app;
  }

  /** registruje i prijavljuje novog korisnika; vraća Cookie zaglavlje i korisnika */
  async function login(): Promise<{ cookie: string; user: PublicUser }> {
    const username = `c_${randomBytes(5).toString('hex')}`;
    usernames.push(username);
    const http = request(appA.getHttpServer() as App);
    await http
      .post('/api/auth/register')
      .send({ username, password: 'password-123' })
      .expect(201);
    const res = await http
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

  /** čeka presence:count sa tačno zadatim brojem */
  const countEquals = (socket: Client, online: number, ms = 3000) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(
        () => reject(new Error(`presence:count ${online} nije stigao`)),
        ms,
      );
      const onCount = (p: { online: number }) => {
        if (p.online !== online) return;
        clearTimeout(t);
        socket.off('presence:count', onCount);
        resolve();
      };
      socket.on('presence:count', onCount);
    });

  /** heartbeat nema ack, pa se čeka da se score pojavi u ZSET-u */
  async function waitForScore(uid: string): Promise<number> {
    for (let i = 0; i < 50; i++) {
      const score = await redis.client.zscore('online:users', uid);
      if (score !== null) return Number(score);
      await sleep(20);
    }
    throw new Error(`heartbeat za ${uid} nije upisan`);
  }

  beforeAll(async () => {
    appA = await boot();
    appB = await boot();
    redis = appA.get(RedisService);
    cassandra = appA.get(CassandraService);
    await appA.get(RecoveryService).settled();
    await appB.get(RecoveryService).settled();
    await flushTestDb(redis.client);
  });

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

  describe('online status', () => {
    beforeEach(() => redis.client.del('online:users'));

    it('heartbeat prijavljenog upisuje userId sa trenutnim vremenom, gost se ne broji', async () => {
      const guest = await connect(appA);
      guest.emit('presence:heartbeat');

      const { cookie, user } = await login();
      const before = Date.now();
      const s = await connect(appA, cookie);
      s.emit('presence:heartbeat');

      const score = await waitForScore(user.id);
      expect(score).toBeGreaterThanOrEqual(before);
      expect(score).toBeLessThanOrEqual(Date.now());
      expect(await redis.client.zcard('online:users')).toBe(1); // gost nije upisan
    });

    it('gost pri povezivanju dobija broj online korisnika', async () => {
      await redis.client.zadd('online:users', Date.now(), 'neko');
      const socket: Client = io(urlOf(appA), {
        transports: ['websocket'],
        reconnection: false,
      });
      clients.push(socket);
      const first = await new Promise<{ online: number }>((resolve) =>
        socket.once('presence:count', resolve),
      );
      expect(first).toEqual({ online: 1 });
    });

    it('broj aktivnih: dva korisnika (jedan sa dva taba) daju 2, svim klijentima na obe instance', async () => {
      const a = await login();
      const b = await login();
      const a1 = await connect(appA, a.cookie);
      const a2 = await connect(appB, a.cookie); // drugi tab istog korisnika
      const b1 = await connect(appB, b.cookie);
      const guestA = await connect(appA);
      const guestB = await connect(appB);

      const gotA = countEquals(guestA, 2);
      const gotB = countEquals(guestB, 2);
      for (const s of [a1, a2, b1]) s.emit('presence:heartbeat');
      await waitForScore(a.user.id);
      await waitForScore(b.user.id);

      await appA.get(PresenceGateway).tick();
      await appB.get(PresenceGateway).tick();
      await Promise.all([gotA, gotB]);
    });

    it('istek prozora: stari heartbeat se ne broji, a čišćenje ga briše', async () => {
      const now = Date.now();
      await redis.client.zadd(
        'online:users',
        now,
        'svez',
        now - PRESENCE_WINDOW_MS - 5_000,
        'star',
      );
      const guest = await connect(appA);
      const got = countEquals(guest, 1);

      await appA.get(PresenceGateway).tick();
      await got;
      expect(await redis.client.zscore('online:users', 'star')).toBeNull();
      expect(await redis.client.zscore('online:users', 'svez')).not.toBeNull();
    });
  });

  describe('chat', () => {
    it('poruka stiže svim klijentima na obe instance, tačno jednom', async () => {
      const { cookie, user } = await login();
      const sender = await connect(appA, cookie);
      const guestA = await connect(appA);
      const guestB = await connect(appB);

      const received: ChatMessagePayload[] = [];
      guestB.on('chat:message', (m) => received.push(m));
      const onA = new Promise<ChatMessagePayload>((r) =>
        guestA.once('chat:message', r),
      );
      const onSender = new Promise<ChatMessagePayload>((r) =>
        sender.once('chat:message', r),
      );

      const ack = await sender.emitWithAck('chat:send', { text: '  zdravo  ' });
      expect(ack).toEqual({ ok: true });

      const msg = await onA;
      expect(msg).toMatchObject({
        uid: user.id,
        username: user.username,
        text: 'zdravo',
      });
      expect(msg.id).toMatch(/^\d+-\d+$/);
      expect(await onSender).toEqual(msg);
      await sleep(200);
      expect(received).toEqual([msg]); // nije duplirano kroz adapter
    });

    it('rate limit: 5 poruka prolazi, 6. se odbija sa RATE_LIMITED', async () => {
      const s = await connect(appA, (await login()).cookie);
      for (let i = 1; i <= 5; i++) {
        expect(await s.emitWithAck('chat:send', { text: `p${i}` })).toEqual({
          ok: true,
        });
      }
      const sixth = await s.emitWithAck('chat:send', { text: 'p6' });
      expect(sixth).toMatchObject({ ok: false, error: 'RATE_LIMITED' });
      expect(sixth.ok === false && sixth.retryInMs).toBeGreaterThan(0);
    });

    it('gost ne može da piše', async () => {
      const before = await redis.client.xlen('chat:global');
      const guest = await connect(appA);
      expect(await guest.emitWithAck('chat:send', { text: 'hej' })).toEqual({
        ok: false,
        error: 'UNAUTHORIZED',
      });
      expect(await redis.client.xlen('chat:global')).toBe(before);
    });

    it('prazna, predugačka i neispravna poruka vraćaju INVALID', async () => {
      const s = await connect(appA, (await login()).cookie);
      for (const payload of [
        { text: '   ' },
        { text: 'x'.repeat(CHAT_MAX_LENGTH + 1) },
        { text: 5 },
        null,
      ]) {
        expect(await s.emitWithAck('chat:send', payload as never)).toEqual({
          ok: false,
          error: 'INVALID',
        });
      }
    });

    it('GET /api/chat/recent vraća poslednjih 50, od najstarije ka najnovijoj', async () => {
      await redis.client.del('chat:global');
      for (let i = 0; i < 55; i++) {
        await redis.client.xadd(
          'chat:global',
          '*',
          'userId',
          'u1',
          'username',
          'pera',
          'text',
          `m${i}`,
          'ts',
          Date.now(),
        );
      }
      const res = await request(appA.getHttpServer() as App)
        .get('/api/chat/recent')
        .expect(200);
      const items = res.body as ChatMessagePayload[];
      expect(items).toHaveLength(50);
      expect(items[0].text).toBe('m5');
      expect(items[49].text).toBe('m54');
      expect(items.map((m) => m.text)).toEqual(
        Array.from({ length: 50 }, (_, i) => `m${i + 5}`),
      );
    });
  });
});
