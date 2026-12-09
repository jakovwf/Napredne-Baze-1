import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { CanvasStatus, OwnedPixel, PixelsPurchasedPayload } from '@pixelboard/shared';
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
      .flush({ pixels: 2, total, available });
    await vi.advanceTimersByTimeAsync(0);
  }

  it('pri povezivanju učitava kupljene piksele, a market:purchased ih dodaje', async () => {
    socket.connect$.next();
    http.expectOne('/api/market/owned').flush([owned(1, 1)]);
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
    req.flush({ pixels: 2, total: 22, available: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.quote()).toEqual({ pixels: 2, total: 22, available: true });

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
    req.flush({ pixels: 2, total: 30, balance: 470, expiresAt: Date.now() + 5000 });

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
    http.expectOne('/api/market/buy').flush(
      { statusCode: 409, code: 'PRICE_CHANGED', message: 'x', total: 34 },
      { status: 409, statusText: 'Conflict' },
    );
    expect(await done).toBeNull();
    expect(store.error()).toContain('34 kr');
    expect(store.selecting()).toBe(true); // izbor ostaje, korisnik potvrđuje novu cenu
    expect(wallet.balance()).toBe(500);

    http
      .expectOne('/api/market/quote?x1=4&y1=7&x2=5&y2=7')
      .flush({ pixels: 2, total: 34, available: true });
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
});

describe('marketErrorMessage', () => {
  const err = (status: number, body: unknown) => new HttpErrorResponse({ status, error: body });

  it('prevodi kodove greške u poruke sa podacima', () => {
    expect(marketErrorMessage(err(409, { code: 'TAKEN', x: 3, y: 9 }))).toContain('(3, 9)');
    expect(marketErrorMessage(err(402, { code: 'INSUFFICIENT_FUNDS', total: 60, balance: 50 }))).toBe(
      'Nemaš dovoljno kredita (treba 60, imaš 50).',
    );
    expect(marketErrorMessage(err(409, { code: 'OWNED_LIMIT', owned: 499 }))).toContain('499');
    expect(marketErrorMessage(err(409, { code: 'ZONE_LOCKED' }))).toContain('zoni');
    expect(marketErrorMessage(err(401, {}))).toContain('Prijavi se');
    expect(marketErrorMessage(new Error('mreža'))).toContain('Nema veze');
  });
});
