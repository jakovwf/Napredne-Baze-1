import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import type { WalletResponse } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';

interface WalletState {
  balance: number | null;
}

const initialState: WalletState = { balance: null };

export const WalletStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, http = inject(HttpClient)) => {
    let session = 0;

    return {
      async load(): Promise<void> {
        const current = session;
        const res = await firstValueFrom(http.get<WalletResponse>('/api/wallet')).catch(() => null);
        if (res && current === session) patchState(store, { balance: res.balance });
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
