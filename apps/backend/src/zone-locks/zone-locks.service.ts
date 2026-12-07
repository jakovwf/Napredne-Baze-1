import { Inject, Injectable } from '@nestjs/common';
import type {
  PublicUser,
  Role,
  Zone,
  ZoneHistoryItem,
  ZoneHistoryPage,
  ZoneLockError,
  ZoneReleaseReason,
  ZoneUnlockError,
} from '@pixelboard/shared';
import { types } from 'cassandra-driver';
import { randomUUID } from 'node:crypto';
import { CassandraService } from '../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { RedisService } from '../redis/redis.service';

export interface ZoneRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type LockResult =
  | { ok: true; zone: Zone }
  | { ok: false; error: ZoneLockError; overlapId?: string };

export type UnlockResult =
  | { ok: true; reason: ZoneReleaseReason }
  | { ok: false; error: ZoneUnlockError };

/** particija aktivnih zona u zone_locks_active */
const ACTIVE_SCOPE = 'main';
/** koliko meseci unazad istorija traži zone */
export const HISTORY_MONTHS = 12;
export const HISTORY_PAGE_SIZE = 20;

const LOCK_ERRORS: Record<string, ZoneLockError> = {
  ERR_NOT_READY: 'NOT_READY',
  ERR_INVALID_COORDS: 'INVALID_COORDS',
  ERR_TOO_LARGE: 'TOO_LARGE',
  ERR_OVERLAP: 'OVERLAP',
  ERR_USER_LIMIT: 'USER_LIMIT',
  ERR_TOTAL_LIMIT: 'TOTAL_LIMIT',
};

/** 'YYYY-MM' (UTC) za particiju zone_locks_by_month */
export function monthOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

/** mesec pre zadatog: '2026-01' → '2025-12' */
export function previousMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** član ZSET-a zones:active, u formatu koji čitaju place_pixel.lua i lock_zone.lua */
export function zoneMember(z: Pick<Zone, 'id' | 'ownerId'> & ZoneRect): string {
  return `${z.id}|${z.x1}|${z.y1}|${z.x2}|${z.y2}|${z.ownerId}`;
}

/** hash zone:{id} u Zone; null ako hash ne postoji ili mu fali polje */
export function parseZoneHash(h: Record<string, string>): Zone | null {
  const nums = ['x1', 'y1', 'x2', 'y2', 'lockedAt', 'expiresAt'].map((k) =>
    Number(h[k]),
  );
  if (!h.id || !h.ownerId || nums.some((n) => !Number.isFinite(n))) return null;
  const [x1, y1, x2, y2, lockedAt, expiresAt] = nums;
  return {
    id: h.id,
    ownerId: h.ownerId,
    ownerName: h.ownerName ?? '',
    x1,
    y1,
    x2,
    y2,
    lockedAt,
    expiresAt,
  };
}

/**
 * kursor istorije: mesec iz kog se čita i Cassandra pageState unutar njega.
 * za "moje zone" mesec ne postoji (jedna particija po vlasniku).
 */
export interface HistoryCursor {
  m?: string;
  p?: string;
}

export function encodeCursor(c: HistoryCursor): string {
  return Buffer.from(JSON.stringify(c)).toString('base64url');
}

/** null ako kursor nije ispravan */
export function decodeCursor(raw: string): HistoryCursor | null {
  try {
    const c = JSON.parse(
      Buffer.from(raw, 'base64url').toString('utf8'),
    ) as unknown;
    if (!c || typeof c !== 'object') return null;
    const { m, p } = c as Record<string, unknown>;
    if (m !== undefined && (typeof m !== 'string' || !/^\d{4}-\d{2}$/.test(m)))
      return null;
    if (p !== undefined && (typeof p !== 'string' || !/^[0-9a-f]+$/i.test(p)))
      return null;
    return { m, p };
  } catch {
    return null;
  }
}

function rowToHistory(r: types.Row): ZoneHistoryItem | null {
  // red bez owner_id je nastao samo od UPDATE-a oslobađanja (zaključavanje još nije upisano)
  if (!r['owner_id']) return null;
  const released = r['released_at'] as Date | null;
  return {
    id: String(r['zone_id']),
    ownerId: String(r['owner_id']),
    ownerName: (r['owner_name'] as string | null) ?? '',
    x1: r['x1'] as number,
    y1: r['y1'] as number,
    x2: r['x2'] as number,
    y2: r['y2'] as number,
    lockedAt: (r['locked_at'] as Date).getTime(),
    expiresAt: (r['expires_at'] as Date).getTime(),
    releasedAt: released ? released.getTime() : null,
    releaseReason: (r['release_reason'] as ZoneReleaseReason | null) ?? null,
  };
}

const HISTORY_COLUMNS =
  'zone_id, owner_id, owner_name, x1, y1, x2, y2, locked_at, expires_at, released_at, release_reason';

/**
 * zone: aktivno stanje u Redisu (hash zone:{id} + ZSET zones:active, menja se samo kroz Lua
 * skripte), istorija i obnova iz Cassandre. koriste ga api (REST, oporavak) i worker (scheduler).
 */
@Injectable()
export class ZoneLocksService {
  constructor(
    private readonly redis: RedisService,
    private readonly lua: LuaScriptsService,
    private readonly db: CassandraService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** atomično: provere (granice, površina, ograničenja, preklapanje) i kreiranje */
  async lock(
    user: PublicUser,
    rect: ZoneRect,
    durationMs: number,
    now = Date.now(),
  ): Promise<LockResult> {
    const id = randomUUID();
    const { maxArea, maxPerUser, maxActive } = this.config.zones;
    const [code, arg] = (await this.lua.run(
      'lock_zone',
      [
        RedisKeys.zonesActive(),
        RedisKeys.zone(id),
        RedisKeys.configCanvas(),
        RedisKeys.canvasStatus(),
        RedisKeys.streamEvents(),
        RedisKeys.zonesUpdates(),
      ],
      [
        id,
        user.id,
        user.username,
        rect.x1,
        rect.y1,
        rect.x2,
        rect.y2,
        now,
        durationMs,
        maxArea,
        maxPerUser,
        maxActive,
      ],
    )) as [string, (string | number)?];

    if (code !== 'OK') {
      const error = LOCK_ERRORS[code] ?? 'NOT_READY';
      return error === 'OVERLAP'
        ? { ok: false, error, overlapId: String(arg) }
        : { ok: false, error };
    }
    return {
      ok: true,
      zone: {
        id,
        ownerId: user.id,
        ownerName: user.username,
        ...rect,
        lockedAt: now,
        expiresAt: Number(arg),
      },
    };
  }

  /**
   * ručno otključavanje (vlasnik, ili admin tuđu zonu) ili istek (requesterId = '',
   * reason = 'expired'). da li je razlog 'admin' odlučuje skripta, koja atomično vidi vlasnika.
   */
  async unlock(
    id: string,
    requesterId: string,
    reason: Exclude<ZoneReleaseReason, 'admin'>,
    now = Date.now(),
    requesterRole: Role | '' = '',
  ): Promise<UnlockResult | { ok: false; error: 'NOT_EXPIRED' }> {
    const [code, r] = (await this.lua.run(
      'unlock_zone',
      [
        RedisKeys.zonesActive(),
        RedisKeys.zone(id),
        RedisKeys.streamEvents(),
        RedisKeys.zonesUpdates(),
      ],
      [id, requesterId, reason, now, requesterRole],
    )) as [string, string?];
    if (code === 'OK') return { ok: true, reason: r as ZoneReleaseReason };
    if (code === 'ERR_NOT_OWNER') return { ok: false, error: 'NOT_OWNER' };
    if (code === 'ERR_NOT_EXPIRED') return { ok: false, error: 'NOT_EXPIRED' };
    return { ok: false, error: 'NOT_FOUND' };
  }

  /** članovi ZSET-a čiji je istek prošao (za scheduler) */
  expiredMembers(now = Date.now()): Promise<string[]> {
    // score = istek, pa su istekle zone one sa score <= now
    return this.redis.client.zrangebyscore(
      RedisKeys.zonesActive(),
      '-inf',
      now,
    );
  }

  /** briše član bez hash-a (hash je nestao, npr. rezervni TTL); vraća broj obrisanih */
  removeMember(member: string): Promise<number> {
    return this.redis.client.zrem(RedisKeys.zonesActive(), member);
  }

  /** aktivne zone, sortirane po isteku */
  async active(now = Date.now()): Promise<Zone[]> {
    // samo neistekle zone
    const members = await this.redis.client.zrangebyscore(
      RedisKeys.zonesActive(),
      `(${now}`,
      '+inf',
    );
    if (members.length === 0) return [];
    const pipe = this.redis.client.pipeline();
    for (const m of members) pipe.hgetall(RedisKeys.zone(m.split('|')[0]));
    const res = (await pipe.exec()) ?? [];
    return res
      .map(([, h]) => parseZoneHash((h ?? {}) as Record<string, string>))
      .filter((z): z is Zone => z !== null);
  }

  /**
   * istorija, najnovije prvo. sve zone: particije po mesecu, od mesečnog kursora unazad
   * (najviše HISTORY_MONTHS meseci); moje zone: jedna particija vlasnika.
   */
  async history(opts: {
    ownerId?: string;
    cursor?: HistoryCursor;
    limit?: number;
    now?: number;
  }): Promise<ZoneHistoryPage> {
    const limit = opts.limit ?? HISTORY_PAGE_SIZE;
    if (opts.ownerId) {
      // jedna stranica iz particije vlasnika
      const res = await this.db.client.execute(
        `SELECT ${HISTORY_COLUMNS} FROM zone_locks_by_owner WHERE owner_id = ?`,
        [opts.ownerId],
        { prepare: true, fetchSize: limit, pageState: opts.cursor?.p },
      );
      return {
        items: res.rows
          .map(rowToHistory)
          .filter((z): z is ZoneHistoryItem => !!z),
        nextCursor: res.pageState ? encodeCursor({ p: res.pageState }) : null,
      };
    }

    const current = monthOf(opts.now ?? Date.now());
    let oldest = current;
    for (let i = 1; i < HISTORY_MONTHS; i++) oldest = previousMonth(oldest);

    let month = opts.cursor?.m ?? current;
    let pageState = opts.cursor?.p;
    const items: ZoneHistoryItem[] = [];
    while (items.length < limit && month >= oldest) {
      // jedna stranica iz particije meseca
      const res = await this.db.client.execute(
        `SELECT ${HISTORY_COLUMNS} FROM zone_locks_by_month WHERE month = ?`,
        [month],
        { prepare: true, fetchSize: limit - items.length, pageState },
      );
      items.push(
        ...res.rows.map(rowToHistory).filter((z): z is ZoneHistoryItem => !!z),
      );
      if (res.pageState) {
        // u ovom mesecu ima još; stranica je puna
        return {
          items,
          nextCursor: encodeCursor({ m: month, p: res.pageState }),
        };
      }
      month = previousMonth(month);
      pageState = undefined;
    }
    return {
      items,
      nextCursor: month >= oldest ? encodeCursor({ m: month }) : null,
    };
  }

  /**
   * posle gubitka Redisa: aktivne zone iz zone_locks_active nazad u zone:{id} i zones:active.
   * istekle se preskaču (TTL ih ionako uskoro briše). ponovljena obnova piše iste vrednosti.
   */
  async restoreActive(now = Date.now()): Promise<number> {
    // sve aktivne zone (jedna particija)
    const res = await this.db.execute(
      'SELECT zone_id, owner_id, owner_name, x1, y1, x2, y2, locked_at, expires_at FROM zone_locks_active WHERE scope = ?',
      [ACTIVE_SCOPE],
    );
    const zones: Zone[] = [];
    for (const r of res.rows) {
      const expiresAt = (r['expires_at'] as Date).getTime();
      if (expiresAt <= now) continue;
      zones.push({
        id: String(r['zone_id']),
        ownerId: String(r['owner_id']),
        ownerName: (r['owner_name'] as string | null) ?? '',
        x1: r['x1'] as number,
        y1: r['y1'] as number,
        x2: r['x2'] as number,
        y2: r['y2'] as number,
        lockedAt: (r['locked_at'] as Date).getTime(),
        expiresAt,
      });
    }
    if (zones.length === 0) return 0;

    const multi = this.redis.client.multi();
    for (const zone of zones) {
      const member = zoneMember(zone);
      const key = RedisKeys.zone(zone.id);
      // isti oblik kao u lock_zone.lua
      multi
        .hset(key, { ...zone, member })
        .pexpireat(key, zone.expiresAt + 3_600_000)
        .zadd(RedisKeys.zonesActive(), zone.expiresAt, member);
    }
    await multi.exec();
    return zones.length;
  }
}
