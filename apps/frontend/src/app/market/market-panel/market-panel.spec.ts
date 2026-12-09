import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { CanvasStatus, PixelsListedPayload, PixelsPurchasedPayload } from '@pixelboard/shared';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/socket/socket';
import { MarketStore } from '../market.store';
import { WalletStore } from '../wallet.store';
import { MarketPanel } from './market-panel';

describe('MarketPanel', () => {
  const socket = {
    marketPurchased$: new Subject<PixelsPurchasedPayload>(),
    marketListed$: new Subject<PixelsListedPayload>(),
    connect$: new Subject<void>(),
    statusChange$: new Subject<{ from: CanvasStatus; to: CanvasStatus }>(),
  };
  const auth = { user: () => ({ id: 'u1', username: 'pera', role: 'user' }) };
  let http: HttpTestingController;
  let market: InstanceType<typeof MarketStore>;
  let wallet: InstanceType<typeof WalletStore>;
  let el: HTMLElement;
  let fixture: ReturnType<typeof TestBed.createComponent<MarketPanel>>;

  const buyOf = (ownerId: string, x: number, expiresAt = Date.now() + 60_000) =>
    socket.marketPurchased$.next({
      x1: x,
      y1: 0,
      x2: x,
      y2: 0,
      ownerId,
      ownerName: ownerId,
      expiresAt,
    });

  /** dugme po tekstu */
  const button = (text: string) =>
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as
      HTMLButtonElement | undefined;

  /** lažni tajmeri blokiraju whenStable, pa se detekcija promena pokreće ručno */
  function render(): void {
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    socket.marketPurchased$ = new Subject();
    socket.marketListed$ = new Subject();
    socket.connect$ = new Subject();
    socket.statusChange$ = new Subject();
    TestBed.configureTestingModule({
      imports: [MarketPanel],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SocketService, useValue: socket },
        { provide: AuthStore, useValue: auth },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    market = TestBed.inject(MarketStore);
    wallet = TestBed.inject(WalletStore);
    market.start();
    fixture = TestBed.createComponent(MarketPanel);
    el = fixture.nativeElement as HTMLElement;
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('bez svojih piksela "Prodaj piksele" je isključeno; posle kupovine uključuje se i broji piksele', async () => {
    render();
    expect(button('Kupi piksele')?.disabled).toBe(false);
    expect(button('Prodaj piksele')?.disabled).toBe(true);

    buyOf('u1', 0);
    buyOf('u1', 1);
    render();
    expect(button('Prodaj piksele')?.disabled).toBe(false);
    expect(el.textContent).toContain('Tvojih piksela: 2');
  });

  it('kupovina: tuđ piksel koji nije na prodaji blokira dugme, bez čekanja servera', async () => {
    buyOf('u2', 3);
    market.startSelecting('buy');
    market.setSelection({ x1: 3, y1: 0, x2: 3, y2: 0 });
    render();
    expect(el.textContent).toContain('nije na prodaju');
    expect(button('Kupi')?.disabled).toBe(true);
  });

  it('kupovina: oglas se kupuje po ceni sa servera, uz oznaku koliko je od korisnika', async () => {
    wallet.set(500);
    buyOf('u2', 4);
    socket.marketListed$.next({
      x1: 4,
      y1: 0,
      x2: 4,
      y2: 0,
      sellerId: 'u2',
      sellerName: 'u2',
      price: 45,
    });
    market.startSelecting('buy');
    market.setSelection({ x1: 4, y1: 0, x2: 5, y2: 0 }); // oglas + slobodan piksel
    render();
    expect(button('Kupi')?.disabled).toBe(true); // cena još nije stigla

    await vi.advanceTimersByTimeAsync(150);
    http
      .expectOne('/api/market/quote?x1=4&y1=0&x2=5&y2=0')
      .flush({ pixels: 2, total: 55, available: true, fromUsers: 1 });
    await vi.advanceTimersByTimeAsync(0);
    render();
    expect(el.textContent).toContain('55 kr');
    expect(el.textContent).toContain('1 od korisnika');
    expect(button('Kupi')?.disabled).toBe(false);

    // krediti ne dovoljni: dugme se gasi i piše zašto
    wallet.set(54);
    render();
    expect(el.textContent).toContain('nemaš dovoljno kredita');
    expect(button('Kupi')?.disabled).toBe(true);
  });

  it('prodaja: izbor sa tuđim pikselom ne dozvoljava prodaju, a cena van opsega gasi "Prodaj"', async () => {
    buyOf('u1', 0);
    buyOf('u2', 1);
    market.startSelecting('sell');
    market.setSelection({ x1: 0, y1: 0, x2: 1, y2: 0 });
    render();
    expect(el.textContent).toContain('samo tvoji pikseli');
    expect(button('Prodaj')?.disabled).toBe(true);
    expect(button('Skini sa prodaje')?.disabled).toBe(true);

    market.setSelection({ x1: 0, y1: 0, x2: 0, y2: 0 });
    render();
    expect(button('Prodaj')?.disabled).toBe(false);
    expect(button('Skini sa prodaje')?.disabled).toBe(false);

    const input = el.querySelector('input') as HTMLInputElement;
    for (const bad of ['0', '1001', '2.5']) {
      input.value = bad;
      input.dispatchEvent(new Event('input'));
      render();
      expect(button('Prodaj')?.disabled, `cena ${bad}`).toBe(true);
    }
    input.value = '35';
    input.dispatchEvent(new Event('input'));
    render();
    expect(button('Prodaj')?.disabled).toBe(false);
  });
});
