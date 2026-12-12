import { DatePipe } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import type { LedgerItem, ZoneHistoryItem, ZoneHistoryPage } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';
import { WalletApi } from '../../wallet/wallet-api';

export function zoneDurationMin(z: ZoneHistoryItem): number {
  return Math.round((z.expiresAt - z.lockedAt) / 60_000);
}

export function zoneEndLabel(z: ZoneHistoryItem, now: number): string {
  if (z.releaseReason === 'manual') return 'otključana';
  if (z.releaseReason === 'admin') return 'otključao admin';
  if (z.releaseReason === 'expired' || z.expiresAt <= now) return 'istekla';
  return 'aktivna';
}

export function ledgerDescription(item: LedgerItem): string {
  return item.kind === 'zone' ? `Zona ${item.details}` : 'Stara transakcija';
}

@Component({
  selector: 'app-zones-history',
  imports: [DatePipe, MatButton, MatProgressBar, MatSlideToggle, RouterLink],
  templateUrl: './zones-history.html',
  styleUrl: './zones-history.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZonesHistory {
  protected readonly auth = inject(AuthStore);
  private readonly http = inject(HttpClient);
  private readonly walletApi = inject(WalletApi);

  protected readonly items = signal<ZoneHistoryItem[]>([]);
  protected readonly mine = signal(false);
  protected readonly loading = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly ledger = signal<LedgerItem[] | null>(null);
  protected readonly ledgerError = signal<string | null>(null);
  protected readonly now = Date.now();
  protected readonly durationMin = zoneDurationMin;
  protected readonly endLabel = (z: ZoneHistoryItem) => zoneEndLabel(z, this.now);
  protected readonly description = ledgerDescription;

  private cursor: string | null = null;
  private seq = 0;

  constructor() {
    void this.reload();

    effect((onCleanup) => {
      const user = this.auth.user();
      let stale = false;
      onCleanup(() => (stale = true));
      this.ledger.set(null);
      this.ledgerError.set(null);
      if (!user) return;
      this.walletApi.ledger().then(
        (items) => {
          if (!stale) this.ledger.set(items);
        },
        () => {
          if (!stale) this.ledgerError.set('Istorija kredita nije učitana.');
        },
      );
    });
  }

  protected async setMine(value: boolean): Promise<void> {
    this.mine.set(value);
    await this.reload();
  }

  private async reload(): Promise<void> {
    this.items.set([]);
    this.cursor = null;
    this.done.set(false);
    await this.loadMore();
  }

  protected async loadMore(): Promise<void> {
    const seq = ++this.seq;
    this.loading.set(true);
    this.error.set(null);
    let params = new HttpParams();
    if (this.cursor) params = params.set('cursor', this.cursor);
    if (this.mine()) params = params.set('mine', 'true');
    try {
      const page = await firstValueFrom(
        this.http.get<ZoneHistoryPage>('/api/zones/history', { params }),
      );
      if (seq !== this.seq) return;
      this.items.update((list) => [...list, ...page.items]);
      this.cursor = page.nextCursor;
      this.done.set(!page.nextCursor);
    } catch {
      if (seq === this.seq) this.error.set('Istorija nije učitana, pokušaj ponovo.');
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }
}
