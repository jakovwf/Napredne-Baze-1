import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import type { LedgerItem, ListedPixel } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';
import { formatDuration } from '../../market/market-logic';
import { MarketStore } from '../../market/market.store';
import { WalletStore } from '../../market/wallet.store';

/** koliko oglasa se prikazuje odjednom (najjeftiniji prvi) */
export const LISTINGS_SHOWN = 100;

/** naziv vrste transakcije kredita */
export function ledgerKindLabel(kind: string): string {
  if (kind === 'purchase') return 'Kupovina';
  if (kind === 'sale') return 'Prodaja';
  return kind;
}

/** stranica tržišta: oglasi korisnika (kupovina jednog piksela) i istorija mojih kredita */
@Component({
  selector: 'app-market-page',
  imports: [DatePipe, MatButton, RouterLink],
  templateUrl: './market-page.html',
  styleUrl: './market-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarketPage {
  protected readonly auth = inject(AuthStore);
  protected readonly wallet = inject(WalletStore);
  private readonly market = inject(MarketStore);
  private readonly http = inject(HttpClient);
  private readonly snack = inject(MatSnackBar);

  protected readonly shown = LISTINGS_SHOWN;
  /** oglasi od najjeftinijeg, a pri istoj ceni oni kojima vlasništvo ranije ističe */
  protected readonly listings = computed(() =>
    Object.values(this.market.listings()).sort(
      (a, b) => a.price - b.price || a.expiresAt - b.expiresAt,
    ),
  );
  protected readonly visible = computed(() => this.listings().slice(0, LISTINGS_SHOWN));
  protected readonly canBuy = computed(
    () => this.auth.status() === 'authenticated' && this.auth.user()?.role !== 'admin',
  );

  protected readonly ledger = signal<LedgerItem[]>([]);
  protected readonly ledgerError = signal<string | null>(null);
  protected readonly buying = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly now = signal(Date.now());
  protected readonly left = (l: ListedPixel) => formatDuration(l.expiresAt - this.now());
  protected readonly kindLabel = ledgerKindLabel;
  protected readonly isMine = (l: ListedPixel) => l.sellerId === this.auth.user()?.id;

  constructor() {
    // oglasi stižu preko store-a (učitavanje pri povezivanju i događaji uživo); ovde se
    // učitavaju i pri otvaranju stranice, za slučaj da je veza tek uspostavljena
    void this.market.load();
    // istorija pripada prijavljenom korisniku; ponovo se učitava kad se promeni stanje kredita
    effect(() => {
      this.wallet.balance();
      if (this.auth.status() === 'authenticated') untracked(() => void this.loadLedger());
    });
    // vreme isteka se osvežava svake sekunde, a istekli oglasi nestaju
    effect((onCleanup) => {
      const id = setInterval(() => {
        this.now.set(Date.now());
        this.market.dropExpired(Date.now());
      }, 1000);
      onCleanup(() => clearInterval(id));
    });
  }

  private async loadLedger(): Promise<void> {
    try {
      this.ledger.set(await firstValueFrom(this.http.get<LedgerItem[]>('/api/market/ledger')));
      this.ledgerError.set(null);
    } catch {
      this.ledgerError.set('Istorija kredita nije učitana.');
    }
  }

  protected async buy(l: ListedPixel): Promise<void> {
    const key = `${l.x}:${l.y}`;
    if (this.buying()) return;
    this.buying.set(key);
    this.error.set(null);
    const out = await this.market.buyOne(l);
    this.buying.set(null);
    if ('error' in out) {
      this.error.set(out.error);
      // cena ili vlasnik su se verovatno promenili
      void this.market.load();
    } else {
      this.snack.open(`Kupio si piksel (${l.x}, ${l.y}) za ${out.res.total} kr.`, 'U redu', {
        duration: 4000,
      });
    }
  }
}
