import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import type { WalletResponse } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';

interface WalletState {
  /** krediti prijavljenog korisnika; null dok nisu učitani */
  balance: number | null;
}

const initialState: WalletState = { balance: null };

/** stanje kredita: učitava se sa servera, a posle poteza stiže u ack-u */
export const WalletStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, http = inject(HttpClient)) => {
    /** raste pri svakom čišćenju, da zakasneo odgovor prethodnog korisnika bude odbačen */
    let session = 0;

    return {
      async load(): Promise<void> {
        const current = session;
        try {
          const res = await firstValueFrom(http.get<WalletResponse>('/api/wallet'));
          if (current === session) patchState(store, { balance: res.balance });
        } catch {
          // 503 tokom oporavka ili nema veze: sledeće povezivanje ponovo učitava
        }
      },

      set(balance: number): void {
        patchState(store, { balance });
      },

      clear(): void {
        session++;
        patchState(store, { balance: null });
      },
    };
  }),
);
