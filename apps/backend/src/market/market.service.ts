import { Inject, Injectable } from '@nestjs/common';
import {
  HEATMAP_CELL_SIZE,
  MARKET_BASE_PRICE,
  MARKET_MAX_OWNED_PER_USER,
  MARKET_MAX_PIXELS_PER_PURCHASE,
  pixelPrice,
  rectArea,
  type LedgerItem,
  type MarketBuyError,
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

export const LEDGER_LIMIT = 50;

/** kupovina piksela od sistema (api) */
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
   * samo ona vidi stanje u istom trenutku u kome ga menja. admin ne kupuje: sme da boji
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
      ],
    )) as [string, (string | number)?, (string | number)?, number?, number?];

    const [code, a, b, c, d] = res;
    if (code === 'OK') {
      return {
        ok: true,
        total: Number(a),
        balance: Number(b),
        expiresAt: Number(c),
        pixels: Number(d),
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
    const [owners, heat] = await Promise.all([
      this.redis.client.hmget(RedisKeys.pixelOwners(), ...fields),
      this.redis.client.hmget(RedisKeys.heatCells(), ...cellList),
    ]);
    const heatOf = new Map(cellList.map((c, i) => [c, Number(heat[i] ?? 0)]));

    let total = 0;
    let taken: { x: number; y: number } | undefined;
    fields.forEach((field, i) => {
      const [x, y] = field.split(':').map(Number);
      total += pixelPrice(heatOf.get(this.cellOf(x, y)) ?? 0);
      if (owners[i] && !taken) taken = { x, y };
    });
    return {
      ok: true,
      quote: {
        pixels,
        total,
        available: !taken,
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
