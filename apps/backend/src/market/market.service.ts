import { Inject, Injectable } from '@nestjs/common';
import {
  HEATMAP_CELL_SIZE,
  MARKET_BASE_PRICE,
  MARKET_MAX_LISTING_PRICE,
  MARKET_MAX_OWNED_PER_USER,
  MARKET_MAX_PIXELS_PER_PURCHASE,
  MARKET_MIN_LISTING_PRICE,
  pixelPrice,
  rectArea,
  type LedgerItem,
  type ListedPixel,
  type MarketBuyError,
  type MarketListError,
  type MarketQuoteResponse,
  type OwnedPixel,
  type PixelRect,
  type PublicUser,
} from '@pixelboard/shared';
import { randomUUID } from 'node:crypto';
import { CassandraService } from '../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { RedisService } from '../redis/redis.service';
import { ownerField, parseOwnedPixel } from './ownership';

export type BuyResult =
  | {
      ok: true;
      pixels: number;
      total: number;
      balance: number;
      expiresAt: number;
      /** koliko piksela je kupljeno od drugih korisnika */
      fromUsers: number;
    }
  | {
      ok: false;
      error: MarketBuyError;
      /** PRICE_CHANGED, INSUFFICIENT_FUNDS */
      total?: number;
      /** INSUFFICIENT_FUNDS */
      balance?: number;
      /** TAKEN */
      x?: number;
      y?: number;
      /** OWNED_LIMIT */
      owned?: number;
    };

export type ListResult =
  | { ok: true; pixels: number }
  | {
      ok: false;
      error: MarketListError;
      /** NOT_OWNER: prvi piksel koji nije korisnikov */
      x?: number;
      y?: number;
    };

export type QuoteResult =
  | { ok: true; quote: MarketQuoteResponse }
  | { ok: false; error: 'NOT_READY' | 'INVALID_RECT' | 'TOO_LARGE' };

const LUA_ERRORS: Record<string, MarketBuyError> = {
  ERR_NOT_READY: 'NOT_READY',
  ERR_INVALID_RECT: 'INVALID_RECT',
  ERR_TOO_LARGE: 'TOO_LARGE',
  ERR_ZONE_LOCKED: 'ZONE_LOCKED',
  ERR_TAKEN: 'TAKEN',
  ERR_PRICE_CHANGED: 'PRICE_CHANGED',
  ERR_INSUFFICIENT: 'INSUFFICIENT_FUNDS',
  ERR_OWNED_LIMIT: 'OWNED_LIMIT',
};

const LIST_LUA_ERRORS: Record<string, MarketListError> = {
  ERR_NOT_READY: 'NOT_READY',
  ERR_INVALID_RECT: 'INVALID_RECT',
  ERR_TOO_LARGE: 'TOO_LARGE',
  ERR_INVALID_PRICE: 'INVALID_PRICE',
  ERR_NOT_OWNER: 'NOT_OWNER',
};

export const LEDGER_LIMIT = 50;

/** kupovina piksela (od sistema ili od korisnika) i oglasi za prodaju (api) */
@Injectable()
export class MarketService {
  constructor(
    private readonly redis: RedisService,
    private readonly lua: LuaScriptsService,
    private readonly db: CassandraService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * atomična kupovina u buy_pixels.lua: cenu, stanje i ograničenja proverava skripta, jer
   * samo ona vidi stanje u istom trenutku u kome ga menja. slobodni pikseli se kupuju od sistema
   * po heat ceni, a tuđi samo ako su na oglasu, po ceni oglasa. admin ne kupuje: sme da boji
   * bilo koji piksel, a nema ni kredite.
   */
  async buy(
    user: PublicUser,
    rect: PixelRect,
    maxTotal: number,
    now = Date.now(),
  ): Promise<BuyResult> {
    if (user.role === 'admin') return { ok: false, error: 'ADMIN' };

    const res = (await this.lua.run(
      'buy_pixels',
      [
        RedisKeys.canvasStatus(),
        RedisKeys.configCanvas(),
        RedisKeys.walletBalances(),
        RedisKeys.heatCells(),
        RedisKeys.pixelOwners(),
        RedisKeys.userPixels(user.id),
        RedisKeys.zonesActive(),
        RedisKeys.streamEvents(),
        RedisKeys.marketUpdates(),
        RedisKeys.marketListings(),
      ],
      [
        user.id,
        user.username,
        rect.x1,
        rect.y1,
        rect.x2,
        rect.y2,
        now,
        maxTotal,
        this.config.market.startCredits,
        HEATMAP_CELL_SIZE,
        MARKET_BASE_PRICE,
        this.config.market.ownershipMs,
        MARKET_MAX_PIXELS_PER_PURCHASE,
        MARKET_MAX_OWNED_PER_USER,
        randomUUID(),
        RedisKeys.userPixelsPrefix(),
      ],
    )) as [
      string,
      (string | number)?,
      (string | number)?,
      number?,
      number?,
      number?,
    ];

    const [code, a, b, c, d, e] = res;
    if (code === 'OK') {
      return {
        ok: true,
        total: Number(a),
        balance: Number(b),
        expiresAt: Number(c),
        pixels: Number(d),
        fromUsers: Number(e ?? 0),
      };
    }
    const error = LUA_ERRORS[code] ?? 'NOT_READY';
    switch (error) {
      case 'TAKEN':
        return { ok: false, error, x: Number(a), y: Number(b) };
      case 'PRICE_CHANGED':
        return { ok: false, error, total: Number(a) };
      case 'INSUFFICIENT_FUNDS':
        return { ok: false, error, total: Number(a), balance: Number(b) };
      case 'OWNED_LIMIT':
        return { ok: false, error, owned: Number(a) };
      default:
        return { ok: false, error };
    }
  }

  /**
   * cena pravougaonika po trenutnom heat-u, bez kupovine (informativno: do same kupovine
   * stanje može da se promeni, pa kupovina nosi najvišu prihvaćenu cenu)
   */
  async quote(rect: PixelRect): Promise<QuoteResult> {
    const [w, h] = await this.redis.client.hmget(
      RedisKeys.configCanvas(),
      'width',
      'height',
    );
    const width = Number(w);
    const height = Number(h);
    if (!w || !h) return { ok: false, error: 'NOT_READY' };
    if (
      rect.x1 > rect.x2 ||
      rect.y1 > rect.y2 ||
      rect.x1 < 0 ||
      rect.y1 < 0 ||
      rect.x2 >= width ||
      rect.y2 >= height
    ) {
      return { ok: false, error: 'INVALID_RECT' };
    }
    const pixels = rectArea(rect);
    if (pixels > MARKET_MAX_PIXELS_PER_PURCHASE) {
      return { ok: false, error: 'TOO_LARGE' };
    }

    const fields: string[] = [];
    const cells = new Set<string>();
    for (let y = rect.y1; y <= rect.y2; y++) {
      for (let x = rect.x1; x <= rect.x2; x++) {
        fields.push(ownerField(x, y));
        cells.add(this.cellOf(x, y));
      }
    }
    const cellList = [...cells];
    const [owners, listed, heat] = await Promise.all([
      this.redis.client.hmget(RedisKeys.pixelOwners(), ...fields),
      this.redis.client.zmscore(RedisKeys.marketListings(), ...fields),
      this.redis.client.hmget(RedisKeys.heatCells(), ...cellList),
    ]);
    const heatOf = new Map(cellList.map((c, i) => [c, Number(heat[i] ?? 0)]));

    let total = 0;
    let fromUsers = 0;
    let taken: { x: number; y: number } | undefined;
    fields.forEach((field, i) => {
      const [x, y] = field.split(':').map(Number);
      if (!owners[i]) {
        total += pixelPrice(heatOf.get(this.cellOf(x, y)) ?? 0);
      } else if (listed[i] !== null) {
        // tuđ piksel na oglasu: cena oglasa (da li je piksel kupčev, odlučuje skripta)
        total += Number(listed[i]);
        fromUsers++;
      } else if (!taken) {
        taken = { x, y };
      }
    });
    return {
      ok: true,
      quote: {
        pixels,
        total,
        available: !taken,
        fromUsers,
        ...(taken ? { taken } : {}),
      },
    };
  }

  /** svi kupljeni pikseli koji još traju (javno: za iscrtavanje) */
  async owned(now = Date.now()): Promise<OwnedPixel[]> {
    // polja kojima je istekao rok redis ne vraća
    const all = await this.redis.client.hgetall(RedisKeys.pixelOwners());
    return Object.entries(all)
      .map(([field, value]) => parseOwnedPixel(field, value))
      .filter((p): p is OwnedPixel => p !== null && p.expiresAt > now);
  }

  /**
   * stavlja svoje piksele na prodaju po ceni po pikselu. atomično u list_pixels.lua: samo
   * trenutni vlasnik sme da prodaje, a to može da se promeni baš između provere i upisa.
   */
  async list(
    user: PublicUser,
    rect: PixelRect,
    price: number,
    now = Date.now(),
  ): Promise<ListResult> {
    if (user.role === 'admin') return { ok: false, error: 'ADMIN' };
    if (
      !Number.isInteger(price) ||
      price < MARKET_MIN_LISTING_PRICE ||
      price > MARKET_MAX_LISTING_PRICE
    ) {
      return { ok: false, error: 'INVALID_PRICE' };
    }
    return this.runList(user, rect, price, now);
  }

  /** skida svoje piksele sa prodaje (cena 0 u skripti znači brisanje oglasa) */
  async unlist(
    user: PublicUser,
    rect: PixelRect,
    now = Date.now(),
  ): Promise<ListResult> {
    if (user.role === 'admin') return { ok: false, error: 'ADMIN' };
    return this.runList(user, rect, 0, now);
  }

  private async runList(
    user: PublicUser,
    rect: PixelRect,
    price: number,
    now: number,
  ): Promise<ListResult> {
    const res = (await this.lua.run(
      'list_pixels',
      [
        RedisKeys.canvasStatus(),
        RedisKeys.configCanvas(),
        RedisKeys.pixelOwners(),
        RedisKeys.marketListings(),
        RedisKeys.streamEvents(),
        RedisKeys.marketUpdates(),
      ],
      [
        user.id,
        user.username,
        rect.x1,
        rect.y1,
        rect.x2,
        rect.y2,
        price,
        MARKET_MAX_PIXELS_PER_PURCHASE,
        now,
        randomUUID(),
      ],
    )) as [string, (string | number)?, (string | number)?];
    const [code, a, b] = res;
    if (code === 'OK') return { ok: true, pixels: Number(a) };
    const error = LIST_LUA_ERRORS[code] ?? 'NOT_READY';
    return error === 'NOT_OWNER'
      ? { ok: false, error, x: Number(a), y: Number(b) }
      : { ok: false, error };
  }

  /**
   * svi oglasi koji važe (javno), od najjeftinijeg. oglas važi dok je njegov autor i dalje
   * vlasnik: istekao piksel ili piksel koji je neko kupio ne računa se, čak i ako je u ZSET-u
   * zaostao oglas (kupovina ga briše, a istek ne radi ništa).
   */
  async listings(now = Date.now()): Promise<ListedPixel[]> {
    const raw = await this.redis.client.zrange(
      RedisKeys.marketListings(),
      0,
      -1,
      'WITHSCORES',
    );
    const fields: string[] = [];
    const prices: number[] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      fields.push(raw[i]);
      prices.push(Number(raw[i + 1]));
    }
    if (fields.length === 0) return [];
    const owners = await this.redis.client.hmget(
      RedisKeys.pixelOwners(),
      ...fields,
    );
    const out: ListedPixel[] = [];
    fields.forEach((field, i) => {
      const owner = owners[i] ? parseOwnedPixel(field, owners[i]) : null;
      if (owner && owner.expiresAt > now) {
        out.push({
          x: owner.x,
          y: owner.y,
          price: prices[i],
          sellerId: owner.ownerId,
          sellerName: owner.ownerName,
          expiresAt: owner.expiresAt,
        });
      }
    });
    return out;
  }

  /** poslednje transakcije kredita korisnika, najnovije prvo */
  async ledger(userId: string, limit = LEDGER_LIMIT): Promise<LedgerItem[]> {
    // jedna particija korisnika, već sortirana po vremenu
    const res = await this.db.execute(
      'SELECT tx_id, created_at, kind, amount, balance_after, details FROM credit_ledger_by_user WHERE user_id = ? LIMIT ?',
      [userId, limit],
    );
    return res.rows.map((r) => ({
      id: String(r['tx_id']),
      createdAt: (r['created_at'] as Date).getTime(),
      kind: r['kind'] as string,
      amount: r['amount'] as number,
      balanceAfter: r['balance_after'] as number,
      details: (r['details'] as string | null) ?? '',
    }));
  }

  private cellOf(x: number, y: number): string {
    return `${Math.floor(x / HEATMAP_CELL_SIZE)}:${Math.floor(y / HEATMAP_CELL_SIZE)}`;
  }
}
