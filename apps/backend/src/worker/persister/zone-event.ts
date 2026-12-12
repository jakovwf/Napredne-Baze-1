import type { ZoneReleaseReason } from '@pixelboard/shared';
import { types } from 'cassandra-driver';
import type { Statement } from './move-writer';

export interface ZoneEvent {
  type: 'zone_locked' | 'zone_extended' | 'zone_released';
  zoneId: string;
  ownerId: string;
  ownerName: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lockedAt: Date;
  expiresAt: Date;
  releasedAt?: Date;
  reason?: ZoneReleaseReason;
  cost?: number;
  balance?: number;
  payerId?: string;
  extraMs?: number;
}

export class InvalidEventError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_SCOPE = 'main';

export function fieldOf(fields: string[], name: string): string | undefined {
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === name) return fields[i + 1];
  }
  return undefined;
}

export function streamMs(streamId: string): number {
  const ms = Number(streamId.split('-')[0]);
  if (!Number.isFinite(ms)) {
    throw new InvalidEventError(`neispravan ID poruke "${streamId}"`);
  }
  return ms;
}

function num(map: Map<string, string>, name: string): number {
  const v = Number(map.get(name));
  if (!map.has(name) || !Number.isInteger(v) || v < 0) {
    throw new InvalidEventError(
      `polje "${name}" nije ceo broj: "${map.get(name)}"`,
    );
  }
  return v;
}

export function parseZoneEvent(fields: string[]): ZoneEvent {
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2)
    map.set(fields[i], fields[i + 1]);

  const type = map.get('type');
  if (
    type !== 'zone_locked' &&
    type !== 'zone_extended' &&
    type !== 'zone_released'
  ) {
    throw new InvalidEventError(`nepoznat tip događaja "${type}"`);
  }
  const zoneId = map.get('zoneId') ?? '';
  const ownerId = map.get('ownerId') ?? '';
  if (!UUID.test(zoneId) || !UUID.test(ownerId)) {
    throw new InvalidEventError(`neispravan zoneId ili ownerId`);
  }
  const event: ZoneEvent = {
    type,
    zoneId,
    ownerId,
    ownerName: map.get('ownerName') ?? '',
    x1: num(map, 'x1'),
    y1: num(map, 'y1'),
    x2: num(map, 'x2'),
    y2: num(map, 'y2'),
    lockedAt: new Date(num(map, 'lockedAt')),
    expiresAt: new Date(num(map, 'expiresAt')),
  };
  if (map.has('cost')) {
    event.cost = num(map, 'cost');
    event.balance = num(map, 'balance');
  }
  if (type === 'zone_extended') {
    const payerId = map.get('payerId') ?? '';
    if (!UUID.test(payerId)) {
      throw new InvalidEventError('neispravan payerId');
    }
    event.payerId = payerId;
    event.extraMs = num(map, 'extraMs');
  }
  if (type === 'zone_released') {
    const reason = map.get('reason');
    if (reason !== 'manual' && reason !== 'expired' && reason !== 'admin') {
      throw new InvalidEventError(`nepoznat razlog "${reason}"`);
    }
    event.releasedAt = new Date(num(map, 'releasedAt'));
    event.reason = reason;
  }
  return event;
}

export function monthKey(d: Date): string {
  return d.toISOString().slice(0, 7);
}

export function zoneEventStatements(
  e: ZoneEvent,
  streamId: string,
  now = Date.now(),
  skipActive = false,
): Statement[] {
  const month = monthKey(e.lockedAt);
  const coords = [e.x1, e.y1, e.x2, e.y2];

  if (e.type === 'zone_released') {
    return releaseStatements(e, month);
  }

  const micros = types.Long.fromNumber(streamMs(streamId) * 1000 + 999);
  const extended = e.type === 'zone_extended';
  const out: Statement[] = extended
    ? [
        {
          query:
            'UPDATE zone_locks_by_month USING TIMESTAMP ? SET expires_at = ? WHERE month = ? AND locked_at = ? AND zone_id = ?',
          params: [micros, e.expiresAt, month, e.lockedAt, e.zoneId],
        },
        {
          query:
            'UPDATE zone_locks_by_owner USING TIMESTAMP ? SET expires_at = ? WHERE owner_id = ? AND locked_at = ? AND zone_id = ?',
          params: [micros, e.expiresAt, e.ownerId, e.lockedAt, e.zoneId],
        },
      ]
    : [
        {
          query:
            'INSERT INTO zone_locks_by_month (month, locked_at, zone_id, owner_id, owner_name, x1, y1, x2, y2, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) USING TIMESTAMP ?',
          params: [
            month,
            e.lockedAt,
            e.zoneId,
            e.ownerId,
            e.ownerName,
            ...coords,
            e.expiresAt,
            micros,
          ],
        },
        {
          query:
            'INSERT INTO zone_locks_by_owner (owner_id, locked_at, zone_id, owner_name, x1, y1, x2, y2, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) USING TIMESTAMP ?',
          params: [
            e.ownerId,
            e.lockedAt,
            e.zoneId,
            e.ownerName,
            ...coords,
            e.expiresAt,
            micros,
          ],
        },
      ];

  const ttl = Math.ceil((e.expiresAt.getTime() - now) / 1000);
  if (ttl > 0 && !skipActive) {
    out.push({
      query:
        'INSERT INTO zone_locks_active (scope, zone_id, owner_id, owner_name, x1, y1, x2, y2, locked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) USING TTL ? AND TIMESTAMP ?',
      params: [
        ACTIVE_SCOPE,
        e.zoneId,
        e.ownerId,
        e.ownerName,
        ...coords,
        e.lockedAt,
        e.expiresAt,
        ttl,
        micros,
      ],
    });
  }

  if (e.cost) {
    const durationMs =
      e.extraMs ?? e.expiresAt.getTime() - e.lockedAt.getTime();
    const minutes = Math.ceil(durationMs / 60_000);
    const userId = e.payerId ?? e.ownerId;
    const label = extended ? 'produženje ' : '';
    out.push(
      {
        query:
          "INSERT INTO credit_ledger_by_user (user_id, created_at, tx_id, kind, amount, balance_after, details) VALUES (?, ?, ?, 'zone', ?, ?, ?)",
        params: [
          userId,
          extended ? new Date(streamMs(streamId)) : e.lockedAt,
          e.zoneId,
          -e.cost,
          e.balance,
          `${e.x1},${e.y1} - ${e.x2},${e.y2} · ${label}${minutes} min`,
        ],
      },
      {
        query:
          'INSERT INTO wallets (scope, user_id, balance) VALUES (?, ?, ?) USING TIMESTAMP ?',
        params: [ACTIVE_SCOPE, userId, e.balance, micros],
      },
    );
  }
  return out;
}

function releaseStatements(e: ZoneEvent, month: string): Statement[] {
  return [
    {
      query:
        'UPDATE zone_locks_by_month SET released_at = ?, release_reason = ? WHERE month = ? AND locked_at = ? AND zone_id = ?',
      params: [e.releasedAt, e.reason, month, e.lockedAt, e.zoneId],
    },
    {
      query:
        'UPDATE zone_locks_by_owner SET released_at = ?, release_reason = ? WHERE owner_id = ? AND locked_at = ? AND zone_id = ?',
      params: [e.releasedAt, e.reason, e.ownerId, e.lockedAt, e.zoneId],
    },
    {
      query: 'DELETE FROM zone_locks_active WHERE scope = ? AND zone_id = ?',
      params: [ACTIVE_SCOPE, e.zoneId],
    },
  ];
}
