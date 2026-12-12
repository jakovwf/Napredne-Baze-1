import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { LedgerItem } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class WalletApi {
  private readonly http = inject(HttpClient);

  ledger(): Promise<LedgerItem[]> {
    return firstValueFrom(this.http.get<LedgerItem[]>('/api/wallet/ledger'));
  }
}
