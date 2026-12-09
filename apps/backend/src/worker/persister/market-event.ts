import { types } from 'cassandra-driver';
import type { Statement } from './move-writer';
import { InvalidEventError } from './zone-event';

/** događaj kupovine piksela iz stream:events (piše ga buy_pixels.lua) */
export interface PurchaseEvent {
  type: 'pixels_purchased';
  txId: string;
  uid: string;
  username: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  pixels: number;
  /** ukupna cena */
  total: number;
  /** krediti posle kupovine */
  balance: number;
  purchasedAt: Date;
  expiresAt: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SCOPE = 'main';

export const PURCHASE_EVENT = 'pixels_purchased';

/** vrednost polja iz [ime, vrednost, ...] liste poruke */
export function fieldOf(fields: string[], name: string): string | undefined {
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === name) return fields[i + 1];
  }
  return undefined;
}

function int(map: Map<string, string>, name: string): number {
  const v = Number(map.get(name));
  if (!map.has(name) || !Number.isInteger(v) || v < 0) {
    throw new InvalidEventError(
      `polje "${name}" nije ceo broj: "${map.get(name)}"`,
    );
  }
  return v;
}

/** baca InvalidEventError za poruku koja ne može da se obradi */
export function parsePurchaseEvent(fields: string[]): PurchaseEvent {
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2)
    map.set(fields[i], fields[i + 1]);

  if (map.get('type') !== PURCHASE_EVENT) {
    throw new InvalidEventError(`nepoznat tip događaja "${map.get('type')}"`);
  }
  const txId = map.get('txId') ?? '';
  const uid = map.get('uid') ?? '';
  if (!UUID.test(txId) || !UUID.test(uid)) {
    throw new InvalidEventError('neispravan txId ili uid');
  }
  const e: PurchaseEvent = {
    type: PURCHASE_EVENT,
    txId,
    uid,
    username: map.get('username') ?? '',
    x1: int(map, 'x1'),
    y1: int(map, 'y1'),
    x2: int(map, 'x2'),
    y2: int(map, 'y2'),
    pixels: int(map, 'pixels'),
    total: int(map, 'total'),
    balance: int(map, 'balance'),
    purchasedAt: new Date(int(map, 'purchasedAt')),
    expiresAt: new Date(int(map, 'expiresAt')),
  };
  if (e.x1 > e.x2 || e.y1 > e.y2) {
    throw new InvalidEventError('pravougaonik nije ispravan');
  }
  return e;
}

/** milisekunde iz ID-a poruke "<ms>-<seq>" (vreme redisa u trenutku XADD) */
export function streamMs(streamId: string): number {
  const ms = Number(streamId.split('-')[0]);
  if (!Number.isFinite(ms)) {
    throw new InvalidEventError(`neispravan ID poruke "${streamId}"`);
  }
  return ms;
}

/**
 * upiti za jednu kupovinu. svi su idempotentni:
 * - istorija: ključ reda je (korisnik, vreme, txId), pa ponovljena isporuka piše isti red;
 * - krediti: USING TIMESTAMP iz vremena u redisu, pa starija poruka koja stigne kasnije ne
 *   pregazi novije stanje. potezi dodaju seq (najviše 999) na milisekunde, a kupovina uvek
 *   999, pa kupovina u istoj milisekundi nema manji timestamp od poteza;
 * - vlasništvo: red živi tačno do isteka (TTL je preostalo vreme, jer upis kasni za kupovinom).
 */
export function purchaseStatements(
  e: PurchaseEvent,
  streamId: string,
  now = Date.now(),
): Statement[] {
  const micros = types.Long.fromNumber(streamMs(streamId) * 1000 + 999);
  const out: Statement[] = [
    {
      query:
        "INSERT INTO credit_ledger_by_user (user_id, created_at, tx_id, kind, amount, balance_after, details) VALUES (?, ?, ?, 'purchase', ?, ?, ?)",
      params: [
        e.uid,
        e.purchasedAt,
        e.txId,
        -e.total,
        e.balance,
        `${e.x1},${e.y1} - ${e.x2},${e.y2} (${e.pixels} kom)`,
      ],
    },
    {
      query:
        'INSERT INTO wallets (scope, user_id, balance) VALUES (?, ?, ?) USING TIMESTAMP ?',
      params: [SCOPE, e.uid, e.balance, micros],
    },
  ];

  const ttl = Math.ceil((e.expiresAt.getTime() - now) / 1000);
  if (ttl > 0) {
    for (let y = e.y1; y <= e.y2; y++) {
      for (let x = e.x1; x <= e.x2; x++) {
        out.push({
          query:
            'INSERT INTO pixel_ownership_active (scope, x, y, owner_id, owner_name, purchased_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) USING TTL ? AND TIMESTAMP ?',
          params: [
            SCOPE,
            x,
            y,
            e.uid,
            e.username,
            e.purchasedAt,
            e.expiresAt,
            ttl,
            micros,
          ],
        });
      }
    }
  }
  return out;
}
