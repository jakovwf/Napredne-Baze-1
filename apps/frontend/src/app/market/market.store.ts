import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import {
  MARKET_MAX_LISTING_PRICE,
  MARKET_MAX_PIXELS_PER_PURCHASE,
  rectArea,
  type ListedPixel,
  type MarketBuyRequest,
  type MarketBuyResponse,
  type MarketErrorBody,
  type MarketListRequest,
  type MarketListResponse,
  type MarketQuoteResponse,
  type OwnedPixel,
} from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../core/auth/auth.store';
import { SocketService } from '../core/socket/socket';
import type { Rect } from '../zones/zone-logic';
import { WalletStore } from './wallet.store';
import {
  ListingMap,
  OwnedMap,
  applyListed,
  applyPurchase,
  dropExpiredListings,
  dropExpiredPixels,
  dropListingsIn,
  pixelKey,
  toListingMap,
  toOwnedMap,
} from './market-logic';

/** izbor na platnu služi ili za kupovinu ili za prodaju svojih piksela */
export type MarketMode = 'buy' | 'sell';

interface MarketState {
  /** svi kupljeni pikseli koji još traju */
  owned: OwnedMap;
  /** pikseli na prodaju */
  listings: ListingMap;
  /** režim izbora na platnu (prevlačenje bira pravougaonik) */
  selecting: boolean;
  mode: MarketMode;
  selection: Rect | null;
  /** cena izabranog pravougaonika sa servera (samo za kupovinu); null dok ne stigne */
  quote: MarketQuoteResponse | null;
  /** kupovina ili oglas je u toku */
  busy: boolean;
  error: string | null;
}

const initialState: MarketState = {
  owned: {},
  listings: {},
  selecting: false,
  mode: 'buy',
  selection: null,
  quote: null,
  busy: false,
  error: null,
};

const QUOTE_DEBOUNCE_MS = 150;

/** poruka (srpski) za grešku kupovine, oglasa ili cene */
export function marketErrorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    const body = err.error as Partial<MarketErrorBody> | null;
    switch (body?.code) {
      case 'TAKEN':
        return `Piksel (${body.x}, ${body.y}) nije na prodaju ili je već tvoj.`;
      case 'PRICE_CHANGED':
        return `Cena je porasla na ${body.total} kr. Proveri i potvrdi ponovo.`;
      case 'INSUFFICIENT_FUNDS':
        return `Nemaš dovoljno kredita (treba ${body.total}, imaš ${body.balance}).`;
      case 'OWNED_LIMIT':
        return `Već imaš ${body.owned} piksela, to je najviše što možeš da poseduješ.`;
      case 'ZONE_LOCKED':
        return 'Deo izbora je u tuđoj zaključanoj zoni.';
      case 'TOO_LARGE':
        return `Odjednom se obrađuje najviše ${MARKET_MAX_PIXELS_PER_PURCHASE} piksela.`;
      case 'INVALID_RECT':
        return 'Izbor mora biti unutar platna.';
      case 'ADMIN':
        return 'Admin ne kupuje ni prodaje piksele, može da boji bilo koji.';
      case 'NOT_READY':
        return 'Platno se vraća, pokušaj za trenutak.';
      case 'INVALID_PRICE':
        return `Cena po pikselu mora biti ceo broj od 1 do ${MARKET_MAX_LISTING_PRICE}.`;
      case 'NOT_OWNER':
        return `Piksel (${body.x}, ${body.y}) nije tvoj ili mu je vlasništvo isteklo.`;
    }
    if (err.status === 401) return 'Prijavi se da kupuješ i prodaješ piksele.';
    if (err.status === 400) return 'Neispravan zahtev.';
  }
  return 'Nema veze sa serverom, pokušaj ponovo.';
}

/** rezultat kupovine: odgovor servera ili poruka greške */
export type PurchaseOutcome = { res: MarketBuyResponse } | { error: string };

/** kupljeni pikseli, oglasi, izbor pravougaonika, kupovina i prodaja (NgRx SignalStore) */
export const MarketStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods(
    (
      store,
      http = inject(HttpClient),
      socket = inject(SocketService),
      auth = inject(AuthStore),
      wallet = inject(WalletStore),
    ) => {
      let started = false;
      let quoteTimer: ReturnType<typeof setTimeout> | undefined;
      /** raste pri svakoj novoj ceni, da zakasneo odgovor za raniji izbor bude odbačen */
      let quoteSeq = 0;

      async function load(): Promise<void> {
        try {
          const [owned, listings] = await Promise.all([
            firstValueFrom(http.get<OwnedPixel[]>('/api/market/owned')),
            firstValueFrom(http.get<ListedPixel[]>('/api/market/listings')),
          ]);
          patchState(store, { owned: toOwnedMap(owned), listings: toListingMap(listings) });
        } catch {
          // sledeće povezivanje ponovo učitava
        }
      }

      async function fetchQuote(rect: Rect): Promise<void> {
        const seq = ++quoteSeq;
        try {
          const quote = await firstValueFrom(
            http.get<MarketQuoteResponse>('/api/market/quote', {
              params: { x1: rect.x1, y1: rect.y1, x2: rect.x2, y2: rect.y2 },
            }),
          );
          if (seq === quoteSeq) patchState(store, { quote });
        } catch (err) {
          if (seq === quoteSeq) patchState(store, { quote: null, error: marketErrorMessage(err) });
        }
      }

      function cancelSelecting(): void {
        clearTimeout(quoteTimer);
        quoteSeq++;
        patchState(store, { selecting: false, selection: null, quote: null, error: null });
      }

      /** moji pikseli u pravougaoniku su bili tuđi posle kupovine: znači da su prodati */
      function soldFromMe(p: { x1: number; y1: number; x2: number; y2: number; ownerId: string }) {
        const me = auth.user()?.id;
        if (!me || p.ownerId === me) return false;
        const owned = store.owned();
        for (let y = p.y1; y <= p.y2; y++) {
          for (let x = p.x1; x <= p.x2; x++) {
            if (owned[pixelKey(x, y)]?.ownerId === me) return true;
          }
        }
        return false;
      }

      /** kupovina pravougaonika po najvišoj prihvaćenoj ceni; novi krediti i vlasništvo odmah */
      async function purchase(rect: Rect, maxTotal: number): Promise<PurchaseOutcome> {
        const body: MarketBuyRequest = { ...rect, maxTotal };
        try {
          const res = await firstValueFrom(http.post<MarketBuyResponse>('/api/market/buy', body));
          wallet.set(res.balance);
          const user = auth.user();
          if (user) {
            // odmah, ne čekajući market:purchased (koji stiže i za sopstvenu kupovinu)
            patchState(store, {
              owned: applyPurchase(store.owned(), {
                ...rect,
                ownerId: user.id,
                ownerName: user.username,
                expiresAt: res.expiresAt,
              }),
              listings: dropListingsIn(store.listings(), rect),
            });
          }
          return { res };
        } catch (err) {
          return { error: marketErrorMessage(err) };
        }
      }

      return {
        /** pretplata na socket; poziva se jednom pri pokretanju, pre connect() */
        start(): void {
          if (started) return;
          started = true;
          socket.marketPurchased$.subscribe((p) => {
            // prodavac dobija novac, a servis to ne javlja posebnim događajem: kredit se osvežava
            if (soldFromMe(p)) void wallet.load();
            patchState(store, {
              owned: applyPurchase(store.owned(), p),
              listings: dropListingsIn(store.listings(), p),
            });
          });
          socket.marketListed$.subscribe((p) =>
            patchState(store, { listings: applyListed(store.listings(), store.owned(), p) }),
          );
          // posle svakog (re)povezivanja i posle oporavka platna (vlasništva su vraćena iz Cassandre)
          socket.connect$.subscribe(() => void load());
          socket.statusChange$.subscribe(({ from, to }) => {
            if (from === 'recovering' && to === 'ready') void load();
          });
        },

        load,

        /** pikseli kojima je vlasništvo isteklo (za istek nema događaja sa servera) */
        dropExpired(now: number): void {
          const owned = dropExpiredPixels(store.owned(), now);
          const listings = dropExpiredListings(store.listings(), now);
          if (owned !== store.owned() || listings !== store.listings()) {
            patchState(store, { owned, listings });
          }
        },

        startSelecting(mode: MarketMode = 'buy'): void {
          patchState(store, { selecting: true, mode, selection: null, quote: null, error: null });
        },

        cancelSelecting,

        /** novi izbor; cena (samo za kupovinu) se traži kad prevlačenje malo zastane */
        setSelection(selection: Rect | null): void {
          clearTimeout(quoteTimer);
          quoteSeq++;
          patchState(store, { selection, quote: null, error: null });
          if (store.mode() !== 'buy') return;
          if (!selection || rectArea(selection) > MARKET_MAX_PIXELS_PER_PURCHASE) return;
          quoteTimer = setTimeout(() => void fetchQuote(selection), QUOTE_DEBOUNCE_MS);
        },

        /**
         * kupuje izabrani pravougaonik po ceni koju je korisnik video (najviša prihvaćena cena);
         * ako je cena u međuvremenu porasla, server odbija, a nova cena se prikazuje
         */
        async buy(): Promise<MarketBuyResponse | null> {
          const rect = store.selection();
          const quote = store.quote();
          if (!rect || !quote || !quote.available || store.busy()) return null;
          patchState(store, { busy: true, error: null });
          const out = await purchase(rect, quote.total);
          if ('res' in out) {
            cancelSelecting();
            patchState(store, { busy: false });
            return out.res;
          }
          patchState(store, { busy: false, error: out.error });
          // nova cena ili novi vlasnik: osveži izbor
          void fetchQuote(rect);
          return null;
        },

        /** kupovina jednog piksela sa stranice tržišta; greška se vraća, ne čuva se u store-u */
        buyOne(listing: ListedPixel): Promise<PurchaseOutcome> {
          return purchase(
            { x1: listing.x, y1: listing.y, x2: listing.x, y2: listing.y },
            listing.price,
          );
        },

        /** stavlja izabrane svoje piksele na prodaju po ceni po pikselu */
        async list(price: number): Promise<number | null> {
          const rect = store.selection();
          if (!rect || store.busy()) return null;
          patchState(store, { busy: true, error: null });
          const body: MarketListRequest = { ...rect, price };
          try {
            const res = await firstValueFrom(
              http.post<MarketListResponse>('/api/market/list', body),
            );
            const user = auth.user();
            if (user) {
              // odmah, ne čekajući market:listed (koji stiže i za sopstveni oglas)
              patchState(store, {
                listings: applyListed(store.listings(), store.owned(), {
                  ...rect,
                  sellerId: user.id,
                  sellerName: user.username,
                  price,
                }),
              });
            }
            patchState(store, { busy: false });
            cancelSelecting();
            return res.pixels;
          } catch (err) {
            patchState(store, { busy: false, error: marketErrorMessage(err) });
            return null;
          }
        },

        /** skida izabrane svoje piksele sa prodaje */
        async unlist(): Promise<number | null> {
          const rect = store.selection();
          if (!rect || store.busy()) return null;
          patchState(store, { busy: true, error: null });
          try {
            const res = await firstValueFrom(
              http.post<MarketListResponse>('/api/market/unlist', rect),
            );
            const user = auth.user();
            if (user) {
              patchState(store, {
                listings: applyListed(store.listings(), store.owned(), {
                  ...rect,
                  sellerId: user.id,
                  sellerName: user.username,
                  price: null,
                }),
              });
            }
            patchState(store, { busy: false });
            cancelSelecting();
            return res.pixels;
          } catch (err) {
            patchState(store, { busy: false, error: marketErrorMessage(err) });
            return null;
          }
        },

        clearError(): void {
          patchState(store, { error: null });
        },
      };
    },
  ),
);
