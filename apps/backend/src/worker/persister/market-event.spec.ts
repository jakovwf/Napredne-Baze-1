import {
  fieldOf,
  parsePurchaseEvent,
  purchaseStatements,
  streamMs,
} from './market-event';
import { InvalidEventError } from './zone-event';

const txId = '33333333-3333-4333-8333-333333333333';
const uid = '22222222-2222-4222-8222-222222222222';
const purchasedAt = Date.UTC(2026, 11, 7, 12, 0, 0);
const expiresAt = purchasedAt + 3_600_000; // sat kasnije

const fields = (over: Record<string, string> = {}): string[] =>
  Object.entries({
    type: 'pixels_purchased',
    txId,
    uid,
    username: 'pera',
    x1: '10',
    y1: '20',
    x2: '11',
    y2: '21',
    pixels: '4',
    total: '44',
    balance: '456',
    purchasedAt: String(purchasedAt),
    expiresAt: String(expiresAt),
    ...over,
  }).flat();

describe('parsePurchaseEvent', () => {
  it('čita sva polja', () => {
    expect(parsePurchaseEvent(fields())).toEqual({
      type: 'pixels_purchased',
      txId,
      uid,
      username: 'pera',
      x1: 10,
      y1: 20,
      x2: 11,
      y2: 21,
      pixels: 4,
      total: 44,
      balance: 456,
      purchasedAt: new Date(purchasedAt),
      expiresAt: new Date(expiresAt),
    });
  });

  it('odbacuje neispravne poruke', () => {
    expect(() => parsePurchaseEvent(fields({ type: 'zone_locked' }))).toThrow(
      InvalidEventError,
    );
    expect(() => parsePurchaseEvent(fields({ uid: 'nije-uuid' }))).toThrow(
      InvalidEventError,
    );
    expect(() => parsePurchaseEvent(fields({ total: '-3' }))).toThrow(
      InvalidEventError,
    );
    expect(() => parsePurchaseEvent(fields({ x2: '9' }))).toThrow(
      InvalidEventError, // x2 < x1
    );
  });
});

describe('purchaseStatements', () => {
  const e = parsePurchaseEvent(fields());
  const streamId = `${purchasedAt + 5}-0`;
  const now = purchasedAt + 10_000;
  const stmts = purchaseStatements(e, streamId, now);

  it('istorija, stanje kredita i po jedan red za svaki piksel (2x2 = 4)', () => {
    expect(stmts).toHaveLength(2 + 4);
    expect(stmts[0].query).toContain('credit_ledger_by_user');
    expect(stmts[0].params).toEqual([
      uid,
      new Date(purchasedAt),
      txId,
      -44, // trošak je negativan
      456,
      '10,20 - 11,21 (4 kom)',
    ]);
    expect(stmts[1].query).toContain('INSERT INTO wallets');
    expect(stmts[1].params.slice(0, 3)).toEqual(['main', uid, 456]);
  });

  it('krediti nose vreme redisa (mikrosekunde, seq 999), vlasništvo TTL preostalog vremena', () => {
    const micros = String((purchasedAt + 5) * 1000 + 999);
    expect(String(stmts[1].params[3])).toBe(micros);

    const own = stmts.slice(2);
    expect(
      new Set(own.map((s) => `${String(s.params[1])},${String(s.params[2])}`)),
    ).toEqual(new Set(['10,20', '10,21', '11,20', '11,21']));
    for (const s of own) {
      expect(s.query).toContain('pixel_ownership_active');
      expect(s.query).toContain('USING TTL ? AND TIMESTAMP ?');
      expect(s.params[7]).toBe(3590); // 3600 s - 10 s koliko je upis kasnio
      expect(String(s.params[8])).toBe(micros);
    }
  });

  it('istekla kupovina ne upisuje vlasništvo, ali ostaje u istoriji', () => {
    const late = purchaseStatements(e, streamId, expiresAt + 1000);
    expect(late).toHaveLength(2);
  });
});

describe('pomoćne funkcije', () => {
  it('fieldOf traži polje u listi [ime, vrednost, ...]', () => {
    expect(fieldOf(['a', '1', 'type', 'x'], 'type')).toBe('x');
    expect(fieldOf(['a', '1'], 'type')).toBeUndefined();
  });

  it('streamMs vraća milisekunde iz ID-a poruke', () => {
    expect(streamMs('1700000000123-7')).toBe(1700000000123);
    expect(() => streamMs('x-1')).toThrow(InvalidEventError);
  });
});
