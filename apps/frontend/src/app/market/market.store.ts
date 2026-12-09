import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import {
  MARKET_MAX_PIXELS_PER_PURCHASE,
  rectArea,
  type MarketBuyRequest,
  type MarketBuyResponse,
  type MarketErrorBody,
  type MarketQuoteResponse,
  type OwnedPixel,
} from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../core/auth/auth.store';
import { SocketService } from '../core/socket/socket';
import type { Rect } from '../zones/zone-logic';
import { WalletStore } from './wallet.store';
import { OwnedMap, applyPurchase, dropExpiredPixels, toOwnedMap } from './market-logic';

interface MarketState {
  /** svi kupljeni pikseli koji još traju */
  owned: OwnedMap;
  /** režim "Kupi piksele": prevlačenje po platnu bira pravougaonik */
  selecting: boolean;
  selection: Rect | null;
  /** cena izabranog pravougaonika sa servera; null dok ne stigne */
  quote: MarketQuoteResponse | null;
  buying: boolean;
  error: string | null;
}

const initialState: MarketState = {
  owned: {},
  selecting: false,
  selection: null,
  quote: null,
  buying: false,
  error: null,
};

const QUOTE_DEBOUNCE_MS = 150;

/** poruka (srpski) za grešku kupovine ili cene */
export function marketErrorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    const body = err.error as Partial<MarketErrorBody> | null;
    switch (body?.code) {
      case 'TAKEN':
        return `Piksel (${body.x}, ${body.y}) je već kupljen.`;
      case 'PRICE_CHANGED':
        return `Cena je porasla na ${body.total} kr. Proveri i potvrdi ponovo.`;
      case 'INSUFFICIENT_FUNDS':
        return `Nemaš dovoljno kredita (treba ${body.total}, imaš ${body.balance}).`;
      case 'OWNED_LIMIT':
        return `Već imaš ${body.owned} piksela, to je najviše što možeš da poseduješ.`;
      case 'ZONE_LOCKED':
        return 'Deo izbora je u tuđoj zaključanoj zoni.';
      case 'TOO_LARGE':
        return `Odjednom se kupuje najviše ${MARKET_MAX_PIXELS_PER_PURCHASE} piksela.`;
      case 'INVALID_RECT':
        return 'Izbor mora biti unutar platna.';
      case 'ADMIN':
        return 'Admin ne kupuje piksele, može da boji bilo koji.';
      case 'NOT_READY':
        return 'Platno se vraća, pokušaj za trenutak.';
    }
    if (err.status === 401) return 'Prijavi se da kupuješ piksele.';
  }
  return 'Nema veze sa serverom, pokušaj ponovo.';
}

/** kupljeni pikseli, izbor pravougaonika i kupovina (NgRx SignalStore) */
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
          const list = await firstValueFrom(http.get<OwnedPixel[]>('/api/market/owned'));
          patchState(store, { owned: toOwnedMap(list) });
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

      return {
        /** pretplata na socket; poziva se jednom pri pokretanju, pre connect() */
        start(): void {
          if (started) return;
          started = true;
          socket.marketPurchased$.subscribe((p) =>
            patchState(store, { owned: applyPurchase(store.owned(), p) }),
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
          const next = dropExpiredPixels(store.owned(), now);
          if (next !== store.owned()) patchState(store, { owned: next });
        },

        startSelecting(): void {
          patchState(store, { selecting: true, selection: null, quote: null, error: null });
        },

        cancelSelecting,

        /** novi izbor; cena se traži sa servera kad prevlačenje malo zastane */
        setSelection(selection: Rect | null): void {
          clearTimeout(quoteTimer);
          quoteSeq++;
          patchState(store, { selection, quote: null, error: null });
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
          if (!rect || !quote || !quote.available || store.buying()) return null;
          patchState(store, { buying: true, error: null });
          const body: MarketBuyRequest = { ...rect, maxTotal: quote.total };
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
              });
            }
            cancelSelecting();
            patchState(store, { buying: false });
            return res;
          } catch (err) {
            patchState(store, { buying: false, error: marketErrorMessage(err) });
            // nova cena ili novi vlasnik: osveži izbor
            void fetchQuote(rect);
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
