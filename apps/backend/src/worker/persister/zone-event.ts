import type { ZoneReleaseReason } from '@pixelboard/shared';
import type { Statement } from './move-writer';

/** događaj zone iz stream:events (pišu ga lock_zone.lua i unlock_zone.lua) */
export interface ZoneEvent {
  type: 'zone_locked' | 'zone_released';
  zoneId: string;
  ownerId: string;
  ownerName: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  lockedAt: Date;
  expiresAt: Date;
  /** samo za zone_released */
  releasedAt?: Date;
  reason?: ZoneReleaseReason;
}

export class InvalidEventError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE_SCOPE = 'main';

function num(map: Map<string, string>, name: string): number {
  const v = Number(map.get(name));
  if (!map.has(name) || !Number.isInteger(v) || v < 0) {
    throw new InvalidEventError(
      `polje "${name}" nije ceo broj: "${map.get(name)}"`,
    );
  }
  return v;
}

/** baca InvalidEventError za poruku koja ne može da se obradi */
export function parseZoneEvent(fields: string[]): ZoneEvent {
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2)
    map.set(fields[i], fields[i + 1]);

  const type = map.get('type');
  if (type !== 'zone_locked' && type !== 'zone_released') {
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

/** 'YYYY-MM' (UTC) mesec zaključavanja, particija zone_locks_by_month */
export function monthKey(d: Date): string {
  return d.toISOString().slice(0, 7);
}

/**
 * upiti za jedan događaj. svi su idempotentni: ključ reda je (mesec, locked_at, zone_id),
 * odnosno (owner_id, locked_at, zone_id), pa ponovljena isporuka piše isti red.
 * zaključavanje ne piše released_* kolone, pa ni zakasnelo zaključavanje ne briše oslobađanje.
 */
export function zoneEventStatements(
  e: ZoneEvent,
  now = Date.now(),
  /** zona se oslobađa u istom batch-u: bez upisa u aktivne (upisi u batch-u idu konkurentno) */
  skipActive = false,
): Statement[] {
  const month = monthKey(e.lockedAt);
  const coords = [e.x1, e.y1, e.x2, e.y2];

  if (e.type === 'zone_locked') {
    const out: Statement[] = [
      {
        query:
          'INSERT INTO zone_locks_by_month (month, locked_at, zone_id, owner_id, owner_name, x1, y1, x2, y2, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        params: [
          month,
          e.lockedAt,
          e.zoneId,
          e.ownerId,
          e.ownerName,
          ...coords,
          e.expiresAt,
        ],
      },
      {
        query:
          'INSERT INTO zone_locks_by_owner (owner_id, locked_at, zone_id, owner_name, x1, y1, x2, y2, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        params: [
          e.ownerId,
          e.lockedAt,
          e.zoneId,
          e.ownerName,
          ...coords,
          e.expiresAt,
        ],
      },
    ];
    // red živi tačno do isteka zone (TTL je preostalo vreme, jer upis kasni za zaključavanjem)
    const ttl = Math.ceil((e.expiresAt.getTime() - now) / 1000);
    if (ttl > 0 && !skipActive) {
      out.push({
        query:
          'INSERT INTO zone_locks_active (scope, zone_id, owner_id, owner_name, x1, y1, x2, y2, locked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) USING TTL ?',
        params: [
          ACTIVE_SCOPE,
          e.zoneId,
          e.ownerId,
          e.ownerName,
          ...coords,
          e.lockedAt,
          e.expiresAt,
          ttl,
        ],
      });
    }
    return out;
  }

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
