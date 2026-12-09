import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type {
  CanvasStatus,
  ListedPixel,
  OwnedPixel,
  PixelsListedPayload,
  PixelsPurchasedPayload,
} from '@pixelboard/shared';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuthStore } from '../core/auth/auth.store';
import { SocketService } from '../core/socket/socket';
import { MarketStore, marketErrorMessage } from './market.store';
import { WalletStore } from './wallet.store';

const owned = (x: number, y: number, ownerId = 'u2'): OwnedPixel => ({
  x,
  y,
  ownerId,
  ownerName: 'mika',
  expiresAt: Date.now() + 60_000,
});

describe('MarketStore', () => {
  const socket = {
    marketPurchased$: new Subject<PixelsPurchasedPayload>(),
    marketListed$: new Subject<PixelsListedPayload>(),
    connect$: new Subject<void>(),
    statusChange$: new Subject<{ from: CanvasStatus; to: CanvasStatus }>(),
  };
  const auth = { user: () => ({ id: 'u1', username: 'pera', role: 'user' }) };
  let http: HttpTestingController;
  let store: InstanceType<typeof MarketStore>;
  let wallet: InstanceType<typeof WalletStore>;

  beforeEach(() => {
    vi.useFakeTimers();
    socket.marketPurchased$ = new Subject();
    socket.marketListed$ = new Subject();
    socket.connect$ = new Subject();
    socket.statusChange$ = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SocketService, useValue: socket },
        { provide: AuthStore, useValue: auth },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(MarketStore);
    wallet = TestBed.inject(WalletStore);
    store.start();
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  /** izbor 2x1 piksela i odgovor servera sa cenom */
  async function selectWithQuote(total = 30, available = true): Promise<void> {
    store.startSelecting();
    store.setSelection({ x1: 4, y1: 7, x2: 5, y2: 7 });
    await vi.advanceTimersByTimeAsync(150);
    http
      .expectOne((r) => r.url === '/api/market/quote' && r.params.get('x2') === '5')
      .flush({ pixels: 2, total, available, fromUsers: 0 });
    await vi.advanceTimersByTimeAsync(0);
  }

  it('pri povezivanju učitava kupljene piksele, a market:purchased ih dodaje', async () => {
    socket.connect$.next();
    http.expectOne('/api/market/owned').flush([owned(1, 1)]);
    http.expectOne('/api/market/listings').flush([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(Object.keys(store.owned())).toEqual(['1:1']);

    socket.marketPurchased$.next({
      x1: 2,
      y1: 2,
      x2: 3,
      y2: 2,
      ownerId: 'u2',
      ownerName: 'mika',
      expiresAt: Date.now() + 1000,
    });
    expect(Object.keys(store.owned()).sort()).toEqual(['1:1', '2:2', '3:2']);
  });

  it('posle oporavka platna ponovo učitava piksele', async () => {
    socket.statusChange$.next({ from: 'ready', to: 'recovering' });
    socket.statusChange$.next({ from: 'recovering', to: 'ready' });
    http.expectOne('/api/market/owned').flush([]);
    http.expectOne('/api/market/listings').flush([]);
    await vi.advanceTimersByTimeAsync(0);
  });

  it('dropExpired uklanja istekle piksele', () => {
    socket.marketPurchased$.next({
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      ownerId: 'u2',
      ownerName: 'mika',
      expiresAt: 1000,
    });
    store.dropExpired(999);
    expect(Object.keys(store.owned())).toHaveLength(1);
    store.dropExpired(1000);
    expect(store.owned()).toEqual({});
  });

  it('cena se traži tek kad prevlačenje zastane, a prevelik izbor se uopšte ne šalje', async () => {
    store.startSelecting();
    store.setSelection({ x1: 0, y1: 0, x2: 0, y2: 0 });
    store.setSelection({ x1: 4, y1: 7, x2: 5, y2: 7 });
    await vi.advanceTimersByTimeAsync(100);
    http.expectNone('/api/market/quote'); // još se prevlači
    await vi.advanceTimersByTimeAsync(60);
    const req = http.expectOne('/api/market/quote?x1=4&y1=7&x2=5&y2=7');
    req.flush({ pixels: 2, total: 22, available: true, fromUsers: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.quote()).toEqual({ pixels: 2, total: 22, available: true, fromUsers: 0 });

    // 11 x 10 = 110 piksela: preko ograničenja, bez zahteva
    store.setSelection({ x1: 0, y1: 0, x2: 10, y2: 9 });
    await vi.advanceTimersByTimeAsync(500);
    http.expectNone('/api/market/quote');
    expect(store.quote()).toBeNull();
  });

  it('kupovina šalje najvišu prihvaćenu cenu, postavlja kredite i odmah označava piksele', async () => {
    await selectWithQuote(30);
    const done = store.buy();
    const req = http.expectOne('/api/market/buy');
    expect(req.request.body).toEqual({ x1: 4, y1: 7, x2: 5, y2: 7, maxTotal: 30 });
    req.flush({
      pixels: 2,
      total: 30,
      balance: 470,
      expiresAt: Date.now() + 5000,
      fromUsers: 0,
    });

    expect(await done).toMatchObject({ pixels: 2, total: 30, balance: 470 });
    expect(wallet.balance()).toBe(470);
    expect(Object.keys(store.owned()).sort()).toEqual(['4:7', '5:7']);
    expect(store.owned()['4:7'].ownerId).toBe('u1');
    expect(store.selecting()).toBe(false);
    expect(store.selection()).toBeNull();
  });

  it('cena porasla: poruka sa novom cenom i osvežen izbor, krediti se ne diraju', async () => {
    wallet.set(500);
    await selectWithQuote(30);
    const done = store.buy();
    http
      .expectOne('/api/market/buy')
      .flush(
        { statusCode: 409, code: 'PRICE_CHANGED', message: 'x', total: 34 },
        { status: 409, statusText: 'Conflict' },
      );
    expect(await done).toBeNull();
    expect(store.error()).toContain('34 kr');
    expect(store.selecting()).toBe(true); // izbor ostaje, korisnik potvrđuje novu cenu
    expect(wallet.balance()).toBe(500);

    http
      .expectOne('/api/market/quote?x1=4&y1=7&x2=5&y2=7')
      .flush({ pixels: 2, total: 34, available: true, fromUsers: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.quote()?.total).toBe(34);
  });

  it('piksel koji je neko već kupio se ne kupuje (bez zahteva)', async () => {
    await selectWithQuote(30, false);
    expect(await store.buy()).toBeNull();
    http.expectNone('/api/market/buy');
  });

  it('cancelSelecting čisti izbor, cenu i grešku', async () => {
    await selectWithQuote(30);
    store.cancelSelecting();
    expect(store.selecting()).toBe(false);
    expect(store.selection()).toBeNull();
    expect(store.quote()).toBeNull();
  });

  const purchased = (over: Partial<PixelsPurchasedPayload> = {}): PixelsPurchasedPayload => ({
    x1: 0,
    y1: 0,
    x2: 0,
    y2: 0,
    ownerId: 'u2',
    ownerName: 'mika',
    expiresAt: Date.now() + 60_000,
    ...over,
  });

  const listed = (over: Partial<PixelsListedPayload> = {}): PixelsListedPayload => ({
    x1: 0,
    y1: 0,
    x2: 1,
    y2: 0,
    sellerId: 'u2',
    sellerName: 'mika',
    price: 40,
    ...over,
  });

  it('market:listed postavlja i skida oglase, ali samo za piksele koje taj prodavac poseduje', () => {
    socket.marketPurchased$.next(purchased({ x2: 1 })); // u2 poseduje (0,0) i (1,0)
    socket.marketListed$.next(listed({ x2: 2 })); // (2,0) niko ne poseduje
    expect(Object.keys(store.listings()).sort()).toEqual(['0:0', '1:0']);
    expect(store.listings()['0:0']).toMatchObject({ price: 40, sellerName: 'mika' });

    socket.marketListed$.next(listed({ price: null, x2: 0 }));
    expect(Object.keys(store.listings())).toEqual(['1:0']);
  });

  it('kupovina briše oglase za pravougaonik, a prodavcu osvežava krediti', async () => {
    // moj piksel (u1) na prodaji
    socket.marketPurchased$.next(purchased({ ownerId: 'u1', ownerName: 'pera' }));
    socket.marketListed$.next(listed({ sellerId: 'u1', sellerName: 'pera', x2: 0 }));
    expect(Object.keys(store.listings())).toEqual(['0:0']);

    // drugi ga je kupio: oglas nestaje, a kredit se ponovo čita sa servera
    socket.marketPurchased$.next(purchased({ ownerId: 'u2' }));
    expect(store.listings()).toEqual({});
    http.expectOne('/api/wallet').flush({ balance: 540 });
    await vi.advanceTimersByTimeAsync(0);
    expect(wallet.balance()).toBe(540);

    // tuđa međusobna kupovina ne dira moj kredit
    socket.marketPurchased$.next(purchased({ x1: 5, x2: 5, ownerId: 'u3' }));
    socket.marketPurchased$.next(purchased({ x1: 5, x2: 5, ownerId: 'u4' }));
    http.expectNone('/api/wallet');
  });

  it('dropExpired uklanja i oglase kojima je vlasništvo isteklo', () => {
    socket.marketPurchased$.next(purchased({ expiresAt: 1000 }));
    socket.marketListed$.next(listed({ x2: 0 }));
    store.dropExpired(1000);
    expect(store.owned()).toEqual({});
    expect(store.listings()).toEqual({});
  });

  it('prodaja: šalje cenu po pikselu, odmah označava oglas i zatvara izbor; skidanje ga briše', async () => {
    socket.marketPurchased$.next(purchased({ ownerId: 'u1', ownerName: 'pera', x2: 1 }));
    store.startSelecting('sell');
    store.setSelection({ x1: 0, y1: 0, x2: 1, y2: 0 });
    await vi.advanceTimersByTimeAsync(500);
    http.expectNone('/api/market/quote'); // prodaja ne traži cenu od servera

    const done = store.list(35);
    const req = http.expectOne('/api/market/list');
    expect(req.request.body).toEqual({ x1: 0, y1: 0, x2: 1, y2: 0, price: 35 });
    req.flush({ pixels: 2 });
    expect(await done).toBe(2);
    expect(Object.values(store.listings()).map((l) => l.price)).toEqual([35, 35]);
    expect(store.selecting()).toBe(false);

    store.startSelecting('sell');
    store.setSelection({ x1: 0, y1: 0, x2: 0, y2: 0 });
    const off = store.unlist();
    http.expectOne('/api/market/unlist').flush({ pixels: 1 });
    expect(await off).toBe(1);
    expect(Object.keys(store.listings())).toEqual(['1:0']);
  });

  it('prodaja tuđeg piksela: poruka greške, izbor ostaje', async () => {
    store.startSelecting('sell');
    store.setSelection({ x1: 3, y1: 3, x2: 3, y2: 3 });
    const done = store.list(10);
    http
      .expectOne('/api/market/list')
      .flush(
        { statusCode: 409, code: 'NOT_OWNER', message: 'x', x: 3, y: 3 },
        { status: 409, statusText: 'Conflict' },
      );
    expect(await done).toBeNull();
    expect(store.error()).toContain('(3, 3)');
    expect(store.selecting()).toBe(true);
  });

  it('buyOne kupuje jedan oglas po ceni oglasa i vraća grešku umesto da je čuva', async () => {
    const listing: ListedPixel = {
      x: 7,
      y: 8,
      price: 45,
      sellerId: 'u2',
      sellerName: 'mika',
      expiresAt: Date.now() + 60_000,
    };
    const ok = store.buyOne(listing);
    const req = http.expectOne('/api/market/buy');
    expect(req.request.body).toEqual({ x1: 7, y1: 8, x2: 7, y2: 8, maxTotal: 45 });
    req.flush({ pixels: 1, total: 45, balance: 455, expiresAt: Date.now() + 5000, fromUsers: 1 });
    expect(await ok).toMatchObject({ res: { total: 45 } });
    expect(wallet.balance()).toBe(455);
    expect(store.owned()['7:8'].ownerId).toBe('u1');

    const fail = store.buyOne(listing);
    http
      .expectOne('/api/market/buy')
      .flush(
        { statusCode: 409, code: 'PRICE_CHANGED', message: 'x', total: 60 },
        { status: 409, statusText: 'Conflict' },
      );
    expect(await fail).toEqual({ error: expect.stringContaining('60 kr') });
    expect(store.error()).toBeNull();
  });
});

describe('marketErrorMessage', () => {
  const err = (status: number, body: unknown) => new HttpErrorResponse({ status, error: body });

  it('prevodi kodove greške u poruke sa podacima', () => {
    expect(marketErrorMessage(err(409, { code: 'TAKEN', x: 3, y: 9 }))).toContain('(3, 9)');
    expect(
      marketErrorMessage(err(402, { code: 'INSUFFICIENT_FUNDS', total: 60, balance: 50 })),
    ).toBe('Nemaš dovoljno kredita (treba 60, imaš 50).');
    expect(marketErrorMessage(err(409, { code: 'OWNED_LIMIT', owned: 499 }))).toContain('499');
    expect(marketErrorMessage(err(409, { code: 'ZONE_LOCKED' }))).toContain('zoni');
    expect(marketErrorMessage(err(409, { code: 'NOT_OWNER', x: 4, y: 5 }))).toContain('(4, 5)');
    expect(marketErrorMessage(err(400, { code: 'INVALID_PRICE' }))).toContain('1000');
    expect(marketErrorMessage(err(401, {}))).toContain('Prijavi se');
    expect(marketErrorMessage(new Error('mreža'))).toContain('Nema veze');
  });
});
