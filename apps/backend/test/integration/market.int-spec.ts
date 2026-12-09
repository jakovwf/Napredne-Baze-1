import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../../src/app.module';
import { CanvasService } from '../../src/canvas/canvas.service';
import { RecoveryService } from '../../src/canvas/recovery.service';
import { CassandraService } from '../../src/cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../../src/config/config';
import { configureApp } from '../../src/configure-app';
import { MarketService, type BuyResult } from '../../src/market/market.service';
import { RedisKeys } from '../../src/redis/keys';
import { LuaScriptsService } from '../../src/redis/lua-scripts.service';
import { RedisService } from '../../src/redis/redis.service';
import {
  parsePurchaseEvent,
  purchaseStatements,
} from '../../src/worker/persister/market-event';
import { executeAll } from '../../src/worker/persister/move-writer';
import { EventsPersisterService } from '../../src/worker/persister/events-persister.service';
import type { StreamEntry } from '../../src/worker/persister/stream-persister';
import { flushTestDb, sleep } from './helpers';

type Role = 'user' | 'admin';

/** zahteva Redis 7.4 (db 1, HPEXPIREAT) i Cassandru (keyspace pixelboard_test) */
describe('kupovina piksela (integration)', () => {
  let app: INestApplication;
  let redis: RedisService;
  let cassandra: CassandraService;
  let canvas: CanvasService;
  let market: MarketService;
  let recovery: RecoveryService;
  let lua: LuaScriptsService;
  let config: AppConfig;

  const user = (role: Role = 'user') => ({
    id: randomUUID(),
    username: `m_${randomBytes(4).toString('hex')}`,
    role,
  });

  const balanceOf = (uid: string) =>
    redis.client.hget(RedisKeys.walletBalances(), uid);

  const setHeat = (cell: string, moves: number) =>
    redis.client.hset(RedisKeys.heatCells(), cell, moves);

  const rect = (x1: number, y1: number, x2 = x1, y2 = y1) => ({
    x1,
    y1,
    x2,
    y2,
  });

  /** kupovina koja mora da uspe */
  async function buyOk(
    u: ReturnType<typeof user>,
    r: ReturnType<typeof rect>,
    maxTotal = 100_000,
  ): Promise<Extract<BuyResult, { ok: true }>> {
    const res = await market.buy(u, r, maxTotal);
    if (!res.ok) throw new Error(`kupovina nije uspela: ${res.error}`);
    return res;
  }

  const fieldExpiry = async (field: string) =>
    (
      (await redis.client.call(
        'HPEXPIRETIME',
        RedisKeys.pixelOwners(),
        'FIELDS',
        '1',
        field,
      )) as number[]
    )[0];

  /** zona drugog korisnika u Redisu, u formatu koji čitaju lua skripte */
  const lockZone = (
    ownerId: string,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ) =>
    redis.client.zadd(
      RedisKeys.zonesActive(),
      Date.now() + 60_000,
      `${randomUUID()}|${x1}|${y1}|${x2}|${y2}|${ownerId}`,
    );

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
    market = app.get(MarketService);
    recovery = app.get(RecoveryService);
    lua = app.get(LuaScriptsService);
    config = app.get<AppConfig>(APP_CONFIG);
    // ostaci prethodnih pokretanja bi se vratili u Redis pri oporavku
    await cassandra.execute('TRUNCATE pixel_ownership_active');
    await cassandra.execute('TRUNCATE pixel_listings_active');
  });

  beforeEach(async () => {
    await recovery.settled();
    await flushTestDb(redis.client);
    await recovery.ensureReady();
    // heat iz Cassandre zavisi od ostalih testova; ovde cene moraju biti tačno poznate
    await redis.client.del(RedisKeys.heatCells());
  });

  afterAll(async () => {
    await cassandra.execute('TRUNCATE pixel_ownership_active');
    await cassandra.execute('TRUNCATE pixel_listings_active');
    await flushTestDb(redis.client);
    await app.close();
  });

  it('kupovina: cena prati heat ćelije, krediti se skidaju, vlasništvo dobija istek, događaj ide u stream', async () => {
    await setHeat('0:0', 100); // 10 + sqrt(100) = 20 po pikselu
    const u = user();
    const before = Date.now();
    const res = await buyOk(u, rect(1, 1, 2, 2), 80);

    expect(res).toMatchObject({ pixels: 4, total: 80, balance: 420 });
    expect(await balanceOf(u.id)).toBe('420');
    // istek je trajanje vlasništva posle kupovine
    expect(res.expiresAt).toBeGreaterThanOrEqual(
      before + config.market.ownershipMs,
    );
    expect(res.expiresAt).toBeLessThanOrEqual(
      Date.now() + config.market.ownershipMs,
    );

    for (const f of ['1:1', '2:1', '1:2', '2:2']) {
      expect(await redis.client.hget(RedisKeys.pixelOwners(), f)).toBe(
        `${u.id}|${res.expiresAt}|${u.username}`,
      );
      // istek je na samom polju hash-a, ne na celom ključu
      expect(await fieldExpiry(f)).toBe(res.expiresAt);
    }
    expect(await redis.client.zcard(RedisKeys.userPixels(u.id))).toBe(4);

    const events = await redis.client.xrange(
      RedisKeys.streamEvents(),
      '-',
      '+',
    );
    expect(events).toHaveLength(1);
    expect(parsePurchaseEvent(events[0][1])).toMatchObject({
      uid: u.id,
      username: u.username,
      x1: 1,
      y2: 2,
      pixels: 4,
      total: 80,
      balance: 420,
    });
  });

  it('pravougaonik preko dve ćelije se naplaćuje po heat-u svake ćelije; quote daje istu cenu', async () => {
    await setHeat('0:0', 100); // 20 po pikselu: x = 8, 9
    await setHeat('1:0', 10000); // 110 po pikselu: x = 10, 11
    const q = await market.quote(rect(8, 0, 11, 0));
    expect(q).toEqual({
      ok: true,
      quote: {
        pixels: 4,
        total: 2 * 20 + 2 * 110,
        available: true,
        fromUsers: 0,
      },
    });

    const res = await buyOk(user(), rect(8, 0, 11, 0));
    expect(res.total).toBe(260);
  });

  it('quote javlja zauzet piksel', async () => {
    const owner = user();
    await buyOk(owner, rect(5, 5));
    const q = await market.quote(rect(4, 5, 6, 5));
    expect(q).toMatchObject({
      ok: true,
      quote: { pixels: 3, available: false, taken: { x: 5, y: 5 } },
    });
    expect(await market.quote(rect(0, 0, 11, 9))).toEqual({
      ok: false,
      error: 'TOO_LARGE', // 12 x 10 = 120 > 100
    });
  });

  it('sve ili ništa: zauzet piksel u pravougaoniku odbija celu kupovinu', async () => {
    const owner = user();
    await buyOk(owner, rect(5, 5));

    const buyer = user();
    const res = await market.buy(buyer, rect(4, 5, 6, 5), 10_000);
    expect(res).toEqual({ ok: false, error: 'TAKEN', x: 5, y: 5 });
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '4:5')).toBeNull();
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '6:5')).toBeNull();
    expect(await redis.client.zcard(RedisKeys.userPixels(buyer.id))).toBe(0);
    // nijedan kredit nije skinut (ni dodeljen: kupac nije ni stigao do novčanika)
    expect(await balanceOf(buyer.id)).toBeNull();
  });

  it('odbijanja ne menjaju stanje: cena porasla, nema kredita, prevelik ili neispravan pravougaonik, admin', async () => {
    const u = user();
    // cena 10 po pikselu, 6 piksela = 60 > prihvaćenih 50
    expect(await market.buy(u, rect(0, 0, 5, 0), 50)).toEqual({
      ok: false,
      error: 'PRICE_CHANGED',
      total: 60,
    });

    await redis.client.hset(RedisKeys.walletBalances(), u.id, 50);
    expect(await market.buy(u, rect(0, 0, 5, 0), 60)).toEqual({
      ok: false,
      error: 'INSUFFICIENT_FUNDS',
      total: 60,
      balance: 50,
    });

    expect(await market.buy(u, rect(0, 0, 10, 9), 10_000)).toEqual({
      ok: false,
      error: 'TOO_LARGE', // 11 x 10 = 110
    });
    expect(await market.buy(u, rect(60, 0, 64, 0), 10_000)).toEqual({
      ok: false,
      error: 'INVALID_RECT', // platno je široko 64 (x do 63)
    });
    expect(await market.buy(u, rect(5, 5, 4, 5), 10_000)).toEqual({
      ok: false,
      error: 'INVALID_RECT',
    });
    expect(await market.buy(user('admin'), rect(0, 0), 10_000)).toEqual({
      ok: false,
      error: 'ADMIN',
    });

    expect(await balanceOf(u.id)).toBe('50');
    expect(await redis.client.hlen(RedisKeys.pixelOwners())).toBe(0);
    expect(await redis.client.xlen(RedisKeys.streamEvents())).toBe(0);
  });

  it('dok oporavak traje kupovina je odbijena', async () => {
    await redis.client.set(RedisKeys.canvasStatus(), 'recovering');
    expect(await market.buy(user(), rect(0, 0), 10_000)).toEqual({
      ok: false,
      error: 'NOT_READY',
    });
  });

  it('ograničenje broja piksela: računa se samo vlasništvo koje traje', async () => {
    const u = user();
    const zset = RedisKeys.userPixels(u.id);
    // 499 aktivnih + 600 isteklih unosa
    const live: (string | number)[] = [];
    for (let i = 0; i < 499; i++) live.push(Date.now() + 60_000, `a:${i}`);
    const dead: (string | number)[] = [];
    for (let i = 0; i < 600; i++) dead.push(Date.now() - 1000, `b:${i}`);
    await redis.client.call('ZADD', zset, ...live, ...dead);

    expect(await market.buy(u, rect(0, 0, 1, 0), 10_000)).toEqual({
      ok: false,
      error: 'OWNED_LIMIT',
      owned: 499,
    });
    // jedan piksel još staje (499 + 1 = 500), a istekli unosi se usput čiste
    await buyOk(u, rect(0, 0));
    expect(await redis.client.zcard(zset)).toBe(500);
  });

  it('zona: tuđa zona blokira kupovinu, a svoja ne', async () => {
    const zoneOwner = user();
    await lockZone(zoneOwner.id, 0, 0, 10, 10);

    const other = user();
    expect(await market.buy(other, rect(5, 5), 10_000)).toMatchObject({
      ok: false,
      error: 'ZONE_LOCKED',
    });
    expect(await market.buy(other, rect(10, 10, 12, 12), 10_000)).toMatchObject(
      { ok: false, error: 'ZONE_LOCKED' }, // preklapa se u uglu
    );
    await buyOk(other, rect(11, 11)); // van zone
    await buyOk(zoneOwner, rect(5, 5)); // u sopstvenoj zoni
  });

  it('zaštita pri bojenju: samo vlasnik i admin boje; vlasništvo ima prednost nad zonom', async () => {
    const owner = user();
    const other = user();
    await buyOk(owner, rect(7, 7));

    const blocked = await canvas.placePixel(other, 7, 7, 3);
    expect(blocked).toMatchObject({
      ok: false,
      error: 'PIXEL_OWNED',
      ownerName: owner.username,
    });
    expect(blocked.ok ? 0 : blocked.ownedUntil).toBeGreaterThan(Date.now());
    // nepromenjeno platno: potez nije izvršen
    expect(await redis.client.xlen(RedisKeys.streamMoves())).toBe(0);

    // drugi piksel istom korisniku nije zaključan
    expect((await canvas.placePixel(other, 8, 8, 3)).ok).toBe(true);
    // admin boji svuda
    expect((await canvas.placePixel(user('admin'), 7, 7, 4)).ok).toBe(true);

    // tuđa zona preko kupljenog piksela: vlasnik i dalje boji, ostali ne
    const zoneOwner = user();
    await lockZone(zoneOwner.id, 0, 0, 10, 10);
    expect((await canvas.placePixel(owner, 7, 7, 5)).ok).toBe(true);
    expect(await canvas.placePixel(user(), 9, 9, 5)).toMatchObject({
      ok: false,
      error: 'ZONE_LOCKED',
    });
    expect(await canvas.placePixel(user(), 7, 7, 5)).toMatchObject({
      ok: false,
      error: 'PIXEL_OWNED', // vlasništvo je jače od zone i za ostale
    });
  });

  it('istek: posle isteka piksel je slobodan za bojenje i ponovnu kupovinu, a nestaje i iz spiska', async () => {
    // kratko vlasništvo (1 s) umesto 24 h
    const quick = new MarketService(redis, lua, cassandra, {
      ...config,
      market: { ...config.market, ownershipMs: 1000 },
    });
    const owner = user();
    const other = user();
    const res = await quick.buy(owner, rect(3, 3), 10_000);
    expect(res.ok).toBe(true);

    expect(await canvas.placePixel(other, 3, 3, 2)).toMatchObject({
      error: 'PIXEL_OWNED',
    });
    expect(await quick.owned()).toHaveLength(1);

    await sleep(1300);
    // redis sam uklanja polje kome je istekao rok
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '3:3')).toBeNull();
    expect(await quick.owned()).toEqual([]);
    expect((await canvas.placePixel(other, 3, 3, 2)).ok).toBe(true);
    // i drugi korisnik može da ga kupi, iako je u spisku prethodnog vlasnika ostao stari unos
    expect((await quick.buy(other, rect(3, 3), 10_000)).ok).toBe(true);
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '3:3')).toContain(
      other.id,
    );
  });

  it('owned() vraća kupljene piksele sa vlasnikom i istekom', async () => {
    const a = user();
    const res = await buyOk(a, rect(2, 2, 3, 2));
    const owned = await market.owned();
    expect(owned).toHaveLength(2);
    expect(owned).toEqual(
      expect.arrayContaining([
        {
          x: 2,
          y: 2,
          ownerId: a.id,
          ownerName: a.username,
          expiresAt: res.expiresAt,
        },
      ]),
    );
  });

  it('50 istovremenih kupovina istog piksela: tačno jedna uspeva i naplaćuje se jednom', async () => {
    const buyers = Array.from({ length: 50 }, () => user());
    const results = await Promise.all(
      buyers.map((b) => market.buy(b, rect(30, 20), 10_000)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error === 'TAKEN')).toHaveLength(
      49,
    );
    expect(await redis.client.hlen(RedisKeys.pixelOwners())).toBe(1);
    expect(await redis.client.xlen(RedisKeys.streamEvents())).toBe(1);
  });

  it('upis u Cassandru i obnova posle gubitka Redisa: vlasništvo, istek i krediti se vraćaju', async () => {
    await setHeat('0:0', 100);
    const u = user();
    const res = await buyOk(u, rect(1, 1, 2, 1)); // 2 piksela po 20 = 40
    expect(res.balance).toBe(460);

    // persister događaja kao u worker-u, ali pokretan ručno; uz kupovinu stiže i neispravna
    // poruka, koja se odbacuje i potvrđuje, da ne blokira ostale
    await redis.client.xadd(RedisKeys.streamEvents(), '*', 'type', 'bogus');
    const entries = (await redis.client.xrange(
      RedisKeys.streamEvents(),
      '-',
      '+',
    )) as StreamEntry[];
    expect(entries).toHaveLength(2);
    const persister = new EventsPersisterService(redis, cassandra, config);
    persister.consumer = `t-${randomUUID().slice(0, 6)}`;
    await persister.ensureGroup();
    await persister.processEntries(entries);
    await persister.processEntries(entries); // ponovljena isporuka: isti redovi

    const ledger = await market.ledger(u.id);
    expect(ledger).toEqual([
      expect.objectContaining({
        kind: 'purchase',
        amount: -40,
        balanceAfter: 460,
        details: '1,1 - 2,1 (2 kom)',
      }),
    ]);

    // pad Redisa: sve se vraća iz Cassandre
    await flushTestDb(redis.client);
    await recovery.ensureReady();

    expect(await balanceOf(u.id)).toBe('460');
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '1:1')).toBe(
      `${u.id}|${res.expiresAt}|${u.username}`,
    );
    expect(await fieldExpiry('2:1')).toBe(res.expiresAt);
    expect(await redis.client.zcard(RedisKeys.userPixels(u.id))).toBe(2);
    // zaštita pri bojenju radi i posle obnove
    expect(await canvas.placePixel(user(), 1, 1, 2)).toMatchObject({
      error: 'PIXEL_OWNED',
    });

    await cassandra.execute('TRUNCATE pixel_ownership_active');
    await cassandra.execute(
      'DELETE FROM credit_ledger_by_user WHERE user_id = ?',
      [u.id],
    );
    await cassandra.execute(
      "DELETE FROM wallets WHERE scope = 'main' AND user_id = ?",
      [u.id],
    );
  });

  it('starija kupovina koja stigne kasnije ne pregazi novije stanje kredita', async () => {
    const uid = randomUUID();
    const mk = (id: string, balance: number) =>
      purchaseStatements(
        parsePurchaseEvent(
          Object.entries({
            type: 'pixels_purchased',
            txId: randomUUID(),
            uid,
            username: 'x',
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 0,
            pixels: 1,
            total: 10,
            balance,
            purchasedAt: Date.now(),
            expiresAt: Date.now() - 1000, // bez vlasništva, samo krediti i istorija
          }).flatMap(([k, v]) => [k, String(v)]),
        ),
        id,
      );
    const now = Date.now();
    await executeAll(cassandra.client, mk(`${now}-0`, 300));
    await executeAll(cassandra.client, mk(`${now - 5000}-0`, 350));

    const res = await cassandra.execute(
      "SELECT balance FROM wallets WHERE scope = 'main' AND user_id = ?",
      [uid],
    );
    expect(res.first()?.['balance']).toBe(300);

    await cassandra.execute(
      'DELETE FROM credit_ledger_by_user WHERE user_id = ?',
      [uid],
    );
    await cassandra.execute(
      "DELETE FROM wallets WHERE scope = 'main' AND user_id = ?",
      [uid],
    );
  });

  it('REST: kupovina traži prijavu, vraća 201 sa stanjem, drugi put 409 TAKEN; quote i owned su javni', async () => {
    const http = () => request(app.getHttpServer() as App);
    const body = { x1: 40, y1: 10, x2: 41, y2: 10, maxTotal: 1000 };
    await http().post('/api/market/buy').send(body).expect(401);

    const username = `m_${randomBytes(5).toString('hex')}`;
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

    // neispravno telo: nedostaje maxTotal
    await http()
      .post('/api/market/buy')
      .set('Cookie', cookie)
      .send({ x1: 1, y1: 1, x2: 1, y2: 1 })
      .expect(400);

    const quote = await http()
      .get('/api/market/quote?x1=40&y1=10&x2=41&y2=10')
      .expect(200);
    expect(quote.body).toEqual({
      pixels: 2,
      total: 20,
      available: true,
      fromUsers: 0,
    });

    const bought = await http()
      .post('/api/market/buy')
      .set('Cookie', cookie)
      .send(body)
      .expect(201);
    expect(bought.body).toMatchObject({ pixels: 2, total: 20, balance: 480 });

    const again = await http()
      .post('/api/market/buy')
      .set('Cookie', cookie)
      .send(body)
      .expect(409);
    expect(again.body).toMatchObject({ code: 'TAKEN', x: 40, y: 10 });

    const wallet = await http()
      .get('/api/wallet')
      .set('Cookie', cookie)
      .expect(200);
    expect(wallet.body).toEqual({ balance: 480 });
    const owned = await http().get('/api/market/owned').expect(200);
    expect(owned.body).toHaveLength(2);

    await cassandra.execute(
      'DELETE FROM users_by_username WHERE username_lower = ?',
      [username],
    );
  });
  // ---- prodaja između korisnika ----

  const listingOf = (field: string) =>
    redis.client.zscore(RedisKeys.marketListings(), field);

  /** stavljanje na prodaju koje mora da uspe */
  async function listOk(
    u: ReturnType<typeof user>,
    r: ReturnType<typeof rect>,
    price: number,
  ) {
    const res = await market.list(u, r, price);
    if (!res.ok) throw new Error(`oglas nije uspeo: ${res.error}`);
    return res;
  }

  /** ručno pokrenut persister događaja: upisuje sve što je u stream:events */
  async function persistEvents(): Promise<void> {
    const entries = (await redis.client.xrange(
      RedisKeys.streamEvents(),
      '-',
      '+',
    )) as StreamEntry[];
    const persister = new EventsPersisterService(redis, cassandra, config);
    persister.consumer = `t-${randomUUID().slice(0, 6)}`;
    await persister.ensureGroup();
    await persister.processEntries(entries);
  }

  it('oglas: samo vlasnik sme da prodaje, cena je ograničena, skidanje briše oglas', async () => {
    const seller = user();
    const other = user();
    await buyOk(seller, rect(3, 3, 4, 3));

    // tuđ i slobodan piksel se ne prodaju
    expect(await market.list(other, rect(3, 3), 50)).toEqual({
      ok: false,
      error: 'NOT_OWNER',
      x: 3,
      y: 3,
    });
    expect(await market.list(seller, rect(3, 3, 5, 3), 50)).toMatchObject({
      ok: false,
      error: 'NOT_OWNER',
      x: 5,
    });
    expect(await redis.client.zcard(RedisKeys.marketListings())).toBe(0);
    // cena i admin
    expect(await market.list(seller, rect(3, 3), 0)).toMatchObject({
      error: 'INVALID_PRICE',
    });
    expect(await market.list(seller, rect(3, 3), 1001)).toMatchObject({
      error: 'INVALID_PRICE',
    });
    expect(await market.list(seller, rect(3, 3), 2.5)).toMatchObject({
      error: 'INVALID_PRICE',
    });
    expect(await market.list(user('admin'), rect(3, 3), 5)).toMatchObject({
      error: 'ADMIN',
    });

    await listOk(seller, rect(3, 3, 4, 3), 50);
    expect(await listingOf('3:3')).toBe('50');
    // ponovni oglas menja cenu
    await listOk(seller, rect(4, 3), 70);
    const listed = await market.listings();
    expect(listed).toEqual([
      expect.objectContaining({ x: 3, y: 3, price: 50, sellerId: seller.id }),
      expect.objectContaining({
        x: 4,
        y: 3,
        price: 70,
        sellerName: seller.username,
      }),
    ]);

    // tuđ pokušaj skidanja ne menja ništa
    expect(await market.unlist(other, rect(3, 3))).toMatchObject({
      error: 'NOT_OWNER',
    });
    expect(await market.unlist(seller, rect(3, 3, 4, 3))).toEqual({
      ok: true,
      pixels: 2,
    });
    expect(await market.listings()).toEqual([]);
  });

  it('kupovina od korisnika: kupac plaća cenu oglasa, prodavac dobija novac, vlasnik se menja', async () => {
    const seller = user();
    const buyer = user();
    await buyOk(seller, rect(10, 10, 11, 10)); // 2 x 10 = 20, ostaje 480
    await listOk(seller, rect(10, 10, 11, 10), 50);

    const quote = await market.quote(rect(10, 10, 11, 10));
    expect(quote).toEqual({
      ok: true,
      quote: { pixels: 2, total: 100, available: true, fromUsers: 2 },
    });

    const before = Date.now();
    const res = await buyOk(buyer, rect(10, 10, 11, 10), 100);
    expect(res).toMatchObject({
      pixels: 2,
      total: 100,
      balance: 400,
      fromUsers: 2,
    });
    expect(await balanceOf(buyer.id)).toBe('400');
    expect(await balanceOf(seller.id)).toBe('580'); // 480 + 100
    // kupac dobija ceo novi period
    expect(res.expiresAt).toBeGreaterThanOrEqual(
      before + config.market.ownershipMs,
    );
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '10:10')).toBe(
      `${buyer.id}|${res.expiresAt}|${buyer.username}`,
    );
    expect(await fieldExpiry('11:10')).toBe(res.expiresAt);
    // spiskovi piksela i oglasi
    expect(await redis.client.zcard(RedisKeys.userPixels(seller.id))).toBe(0);
    expect(await redis.client.zcard(RedisKeys.userPixels(buyer.id))).toBe(2);
    expect(await redis.client.zcard(RedisKeys.marketListings())).toBe(0);
    expect(await market.listings()).toEqual([]);

    // prodavac više ne boji, kupac boji
    expect(await canvas.placePixel(seller, 10, 10, 3)).toMatchObject({
      error: 'PIXEL_OWNED',
      ownerName: buyer.username,
    });
    expect((await canvas.placePixel(buyer, 10, 10, 3)).ok).toBe(true);
    // novi vlasnik ne može da kupi svoj piksel (nije na oglasu)
    expect(await market.buy(buyer, rect(10, 10), 1000)).toMatchObject({
      error: 'TAKEN',
    });
  });

  it('mešovita kupovina: slobodni pikseli po heat ceni, oglasi po ceni oglasa; sve ili ništa', async () => {
    await setHeat('0:0', 100); // 20 po slobodnom pikselu
    const seller = user();
    const buyer = user();
    await buyOk(seller, rect(1, 1)); // 20, ostaje 480
    await listOk(seller, rect(1, 1), 35);

    // (0,1) je slobodan, (1,1) je oglas, (2,1) je slobodan: 20 + 35 + 20
    const quote = await market.quote(rect(0, 1, 2, 1));
    expect(quote).toMatchObject({
      ok: true,
      quote: { pixels: 3, total: 75, available: true, fromUsers: 1 },
    });
    // cena oglasa porasla pre kupovine
    await listOk(seller, rect(1, 1), 40);
    expect(await market.buy(buyer, rect(0, 1, 2, 1), 75)).toEqual({
      ok: false,
      error: 'PRICE_CHANGED',
      total: 80,
    });
    expect(await balanceOf(buyer.id)).toBeNull();
    expect(await redis.client.hget(RedisKeys.pixelOwners(), '0:1')).toBeNull();

    const res = await buyOk(buyer, rect(0, 1, 2, 1), 80);
    expect(res).toMatchObject({ total: 80, balance: 420, fromUsers: 1 });
    expect(await balanceOf(seller.id)).toBe('520'); // 480 + 40

    // neprodavan tuđ piksel u pravougaoniku odbija sve
    const other = user();
    await buyOk(other, rect(20, 20));
    expect(await market.buy(buyer, rect(19, 20, 20, 20), 1000)).toEqual({
      ok: false,
      error: 'TAKEN',
      x: 20,
      y: 20,
    });
    expect(
      await redis.client.hget(RedisKeys.pixelOwners(), '19:20'),
    ).toBeNull();
  });

  it('više prodavaca u jednoj kupovini: svaki dobija svoj iznos', async () => {
    const a = user();
    const b = user();
    const buyer = user();
    await buyOk(a, rect(5, 5)); // a: 490
    await buyOk(b, rect(6, 5, 7, 5)); // b: 480
    await listOk(a, rect(5, 5), 30);
    await listOk(b, rect(6, 5, 7, 5), 25);

    const res = await buyOk(buyer, rect(5, 5, 7, 5), 1000); // 30 + 25 + 25
    expect(res).toMatchObject({ total: 80, balance: 420, fromUsers: 3 });
    expect(await balanceOf(a.id)).toBe('520');
    expect(await balanceOf(b.id)).toBe('530');
    expect(await redis.client.zcard(RedisKeys.userPixels(buyer.id))).toBe(3);
  });

  it('oglas ne važi posle kupovine ni posle isteka vlasništva', async () => {
    const seller = user();
    await buyOk(seller, rect(8, 8));
    await listOk(seller, rect(8, 8), 99);

    // istek: polje nestaje, oglas zaostaje u ZSET-u, ali se ne vidi
    await redis.client.call(
      'HPEXPIREAT',
      RedisKeys.pixelOwners(),
      Date.now() + 100,
      'FIELDS',
      '1',
      '8:8',
    );
    await sleep(300);
    expect(await listingOf('8:8')).toBe('99');
    expect(await market.listings()).toEqual([]);

    // slobodan piksel se kupuje od sistema po heat ceni, a zaostali oglas se briše
    const buyer = user();
    expect(await buyOk(buyer, rect(8, 8))).toMatchObject({
      total: 10,
      fromUsers: 0,
    });
    expect(await listingOf('8:8')).toBeNull();
  });

  it('50 istovremenih kupovina istog oglasa: tačno jedna uspeva, prodavac dobija novac jednom', async () => {
    const seller = user();
    await buyOk(seller, rect(12, 12)); // 490
    await listOk(seller, rect(12, 12), 60);
    const buyers = Array.from({ length: 50 }, () => user());
    const results = await Promise.all(
      buyers.map((b) => market.buy(b, rect(12, 12), 60)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.error === 'TAKEN')).toHaveLength(
      49,
    );
    expect(await balanceOf(seller.id)).toBe('550'); // 490 + 60, ne više
  });

  it('upis u Cassandru i obnova: prodaja, krediti oba korisnika i oglasi; kupljen piksel nema oglas', async () => {
    const seller = user();
    const buyer = user();
    await buyOk(seller, rect(1, 1, 3, 1)); // 3 x 10, ostaje 470
    await listOk(seller, rect(1, 1, 3, 1), 20);
    await buyOk(buyer, rect(1, 1), 20); // kupuje (1,1); (2,1) i (3,1) ostaju na oglasu
    await persistEvents();

    // istorija oba korisnika
    expect(await market.ledger(seller.id)).toEqual([
      expect.objectContaining({
        kind: 'sale',
        amount: 20,
        balanceAfter: 490,
        details: `prodato 1 kom, kupac ${buyer.username}`,
      }),
      expect.objectContaining({ kind: 'purchase', amount: -30 }),
    ]);
    expect(await market.ledger(buyer.id)).toEqual([
      expect.objectContaining({
        kind: 'purchase',
        amount: -20,
        balanceAfter: 480,
      }),
    ]);

    await flushTestDb(redis.client);
    await recovery.ensureReady();

    expect(await balanceOf(seller.id)).toBe('490');
    expect(await balanceOf(buyer.id)).toBe('480');
    // novi vlasnik (1,1) je kupac, prodavac zadržava ostala dva
    expect(
      (await redis.client.hget(RedisKeys.pixelOwners(), '1:1'))?.split('|')[0],
    ).toBe(buyer.id);
    expect(
      (await redis.client.hget(RedisKeys.pixelOwners(), '2:1'))?.split('|')[0],
    ).toBe(seller.id);
    // oglasi: prodat piksel nema oglas (red u Cassandri je zastareo), preostala dva imaju
    expect(await listingOf('1:1')).toBeNull();
    expect(await listingOf('2:1')).toBe('20');
    expect(await listingOf('3:1')).toBe('20');
    expect((await market.listings()).map((l) => `${l.x}:${l.y}`)).toEqual([
      '2:1',
      '3:1',
    ]);

    // skidanje sa prodaje se takođe pamti
    await listOk(seller, rect(2, 1), 0 + 1);
    expect(await market.unlist(seller, rect(3, 1))).toMatchObject({ ok: true });
    await persistEvents();
    await flushTestDb(redis.client);
    await recovery.ensureReady();
    expect(await listingOf('3:1')).toBeNull();
    expect(await listingOf('2:1')).toBe('1');

    await cassandra.execute('TRUNCATE pixel_ownership_active');
    await cassandra.execute('TRUNCATE pixel_listings_active');
    for (const u of [seller, buyer]) {
      await cassandra.execute(
        'DELETE FROM credit_ledger_by_user WHERE user_id = ?',
        [u.id],
      );
      await cassandra.execute(
        "DELETE FROM wallets WHERE scope = 'main' AND user_id = ?",
        [u.id],
      );
    }
  });

  it('oglas iz Cassandre ne vraća se posle ponovne kupovine istog piksela od sistema', async () => {
    const seller = user();
    await buyOk(seller, rect(15, 15));
    await listOk(seller, rect(15, 15), 40);
    await persistEvents();

    // vlasništvo ističe, pa ga isti korisnik ponovo kupuje od sistema (oglas se briše u Redisu)
    await redis.client.hdel(RedisKeys.pixelOwners(), '15:15');
    await sleep(5);
    await buyOk(seller, rect(15, 15));
    expect(await listingOf('15:15')).toBeNull();
    await persistEvents();

    await flushTestDb(redis.client);
    await recovery.ensureReady();
    expect(await listingOf('15:15')).toBeNull(); // listed_at je stariji od purchased_at

    await cassandra.execute('TRUNCATE pixel_ownership_active');
    await cassandra.execute('TRUNCATE pixel_listings_active');
    await cassandra.execute(
      'DELETE FROM credit_ledger_by_user WHERE user_id = ?',
      [seller.id],
    );
    await cassandra.execute(
      "DELETE FROM wallets WHERE scope = 'main' AND user_id = ?",
      [seller.id],
    );
  });

  it('REST: oglas i skidanje traže prijavu i vlasništvo; listings je javan', async () => {
    const http = () => request(app.getHttpServer() as App);
    const login = async () => {
      const username = `m_${randomBytes(5).toString('hex')}`;
      await http()
        .post('/api/auth/register')
        .send({ username, password: 'password-123' })
        .expect(201);
      const res = await http()
        .post('/api/auth/login')
        .send({ username, password: 'password-123' })
        .expect(200);
      return {
        username,
        cookie: (res.headers['set-cookie'] as unknown as string[])[0].split(
          ';',
        )[0],
      };
    };
    const seller = await login();
    const buyer = await login();
    const one = { x1: 50, y1: 5, x2: 50, y2: 5 };

    await http()
      .post('/api/market/list')
      .send({ ...one, price: 30 })
      .expect(401);
    await http()
      .post('/api/market/buy')
      .set('Cookie', seller.cookie)
      .send({ ...one, maxTotal: 10 })
      .expect(201);
    // tuđ piksel i neispravna cena
    await http()
      .post('/api/market/list')
      .set('Cookie', buyer.cookie)
      .send({ ...one, price: 30 })
      .expect(409)
      .expect((r) =>
        expect(r.body).toMatchObject({ code: 'NOT_OWNER', x: 50, y: 5 }),
      );
    await http()
      .post('/api/market/list')
      .set('Cookie', seller.cookie)
      .send({ ...one, price: 5000 })
      .expect(400);

    await http()
      .post('/api/market/list')
      .set('Cookie', seller.cookie)
      .send({ ...one, price: 30 })
      .expect(200)
      .expect({ pixels: 1 });
    const listings = await http().get('/api/market/listings').expect(200);
    expect(listings.body).toEqual([
      expect.objectContaining({
        x: 50,
        y: 5,
        price: 30,
        sellerName: seller.username,
      }),
    ]);

    const bought = await http()
      .post('/api/market/buy')
      .set('Cookie', buyer.cookie)
      .send({ ...one, maxTotal: 30 })
      .expect(201);
    expect(bought.body).toMatchObject({
      total: 30,
      balance: 470,
      fromUsers: 1,
    });
    await http()
      .post('/api/market/unlist')
      .set('Cookie', seller.cookie)
      .send(one)
      .expect(409); // više nije njegov
    const wallet = await http()
      .get('/api/wallet')
      .set('Cookie', seller.cookie)
      .expect(200);
    expect(wallet.body).toEqual({ balance: 520 }); // 490 + 30

    for (const u of [seller, buyer]) {
      await cassandra.execute(
        'DELETE FROM users_by_username WHERE username_lower = ?',
        [u.username],
      );
    }
  });
});
