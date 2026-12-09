import {
  fieldOf,
  listedStatements,
  parseListedEvent,
  parsePurchaseEvent,
  parseSalesEvent,
  purchaseStatements,
  salesStatements,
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

describe('prodaje korisnicima', () => {
  const seller = '44444444-4444-4444-8444-444444444444';
  const salesFields = (
    sales: unknown = [
      { uid: seller, username: 'mika', amount: 60, pixels: 2, balance: 540 },
    ],
  ) =>
    Object.entries({
      type: 'pixels_sales',
      txId,
      buyer: 'pera',
      purchasedAt: String(purchasedAt),
      sales: JSON.stringify(sales),
    }).flat();

  it('parseSalesEvent čita prodavce', () => {
    const e = parseSalesEvent(salesFields());
    expect(e.buyer).toBe('pera');
    expect(e.sales).toEqual([
      { uid: seller, username: 'mika', amount: 60, pixels: 2, balance: 540 },
    ]);
  });

  it('parseSalesEvent odbija neispravan JSON, prazan niz i lošu stavku', () => {
    expect(() =>
      parseSalesEvent(
        salesFields('x').map((v) => (v === '"x"' ? 'nije json' : v)),
      ),
    ).toThrow(InvalidEventError);
    expect(() => parseSalesEvent(salesFields([]))).toThrow(InvalidEventError);
    expect(() =>
      parseSalesEvent(
        salesFields([{ uid: 'nije-uuid', amount: 1, pixels: 1, balance: 1 }]),
      ),
    ).toThrow(InvalidEventError);
    expect(() =>
      parseSalesEvent(
        salesFields([{ uid: seller, amount: -5, pixels: 1, balance: 1 }]),
      ),
    ).toThrow(InvalidEventError);
  });

  it('salesStatements: istorija (+ iznos) i stanje prodavca sa vremenom iz streama', () => {
    const [ledger, wallet] = salesStatements(
      parseSalesEvent(salesFields()),
      '1700000000000-0',
    );
    expect(ledger.query).toContain("'sale'");
    expect(ledger.params).toEqual([
      seller,
      new Date(purchasedAt),
      txId,
      60,
      540,
      'prodato 2 kom, kupac pera',
    ]);
    expect(wallet.query).toContain('USING TIMESTAMP');
    expect(String(wallet.params?.[3])).toBe('1700000000000999');
  });
});

describe('oglasi', () => {
  const listedFields = (over: Record<string, string> = {}): string[] =>
    Object.entries({
      type: 'pixels_listed',
      txId,
      uid,
      username: 'pera',
      x1: '1',
      y1: '2',
      x2: '2',
      y2: '2',
      pixels: '2',
      price: '35',
      listedAt: String(purchasedAt),
      ...over,
    }).flat();

  it('parseListedEvent čita polja i odbija neispravan pravougaonik', () => {
    expect(parseListedEvent(listedFields())).toMatchObject({
      uid,
      price: 35,
      pixels: 2,
    });
    expect(() => parseListedEvent(listedFields({ x1: '5' }))).toThrow(
      InvalidEventError,
    );
    expect(() => parseListedEvent(listedFields({ price: 'abc' }))).toThrow(
      InvalidEventError,
    );
  });

  it('cena veća od 0 piše oglas po pikselu, a cena 0 ga briše, oba sa vremenom iz streama', () => {
    const put = listedStatements(
      parseListedEvent(listedFields()),
      '1700000000000-3',
    );
    expect(put).toHaveLength(2);
    expect(put[0].query).toContain('INSERT INTO pixel_listings_active');
    expect(put[0].params?.slice(0, 6)).toEqual(['main', 1, 2, uid, 'pera', 35]);
    expect(String(put[0].params?.[7])).toBe('1700000000000999');

    const del = listedStatements(
      parseListedEvent(listedFields({ price: '0' })),
      '1700000000000-3',
    );
    expect(del).toHaveLength(2);
    expect(del[0].query).toContain(
      'DELETE FROM pixel_listings_active USING TIMESTAMP',
    );
    expect(del[1].params?.slice(1)).toEqual(['main', 2, 2]);
  });
});
