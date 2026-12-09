import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatSnackBar } from '@angular/material/snack-bar';
import {
  MARKET_MAX_LISTING_PRICE,
  MARKET_MAX_PIXELS_PER_PURCHASE,
  MARKET_MIN_LISTING_PRICE,
} from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { rectArea, rectHeight, rectWidth } from '../../zones/zone-logic';
import { countOwnedBy, formatDuration, summarizeSelection } from '../market-logic';
import { LISTED_FILL, MINE_FILL } from '../market-layer/market-layer';
import { MarketStore } from '../market.store';
import { WalletStore } from '../wallet.store';

const DEFAULT_LIST_PRICE = 20;

/**
 * kontrole tržišta u doku (samo prijavljeni, ne admin): izbor pravougaonika na platnu pa
 * kupovina (od sistema ili od korisnika, cena sa servera) ili prodaja svojih piksela po ceni
 * koju vlasnik sam odredi.
 */
@Component({
  selector: 'app-market-panel',
  imports: [MatButton],
  templateUrl: './market-panel.html',
  styleUrl: './market-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarketPanel {
  protected readonly market = inject(MarketStore);
  protected readonly wallet = inject(WalletStore);
  private readonly auth = inject(AuthStore);
  private readonly snack = inject(MatSnackBar);

  protected readonly maxPixels = MARKET_MAX_PIXELS_PER_PURCHASE;
  protected readonly priceMin = MARKET_MIN_LISTING_PRICE;
  protected readonly priceMax = MARKET_MAX_LISTING_PRICE;
  protected readonly mineFill = MINE_FILL;
  protected readonly listedFill = LISTED_FILL;

  /** cena po pikselu koju vlasnik traži pri prodaji */
  protected readonly price = signal(DEFAULT_LIST_PRICE);
  protected readonly priceValid = computed(() => {
    const p = this.price();
    return Number.isInteger(p) && p >= this.priceMin && p <= this.priceMax;
  });

  protected readonly size = computed(() => {
    const s = this.market.selection();
    return s ? { w: rectWidth(s), h: rectHeight(s), area: rectArea(s) } : null;
  });
  protected readonly tooLarge = computed(() => (this.size()?.area ?? 0) > this.maxPixels);
  protected readonly myCount = computed(() => {
    const id = this.auth.user()?.id;
    return id ? countOwnedBy(this.market.owned(), id) : 0;
  });
  protected readonly myListedCount = computed(() => {
    const id = this.auth.user()?.id;
    return id ? Object.values(this.market.listings()).filter((l) => l.sellerId === id).length : 0;
  });
  /** šta je u izboru (moji, tuđi na prodaju, zaključani, slobodni) */
  protected readonly summary = computed(() => {
    const s = this.market.selection();
    return s
      ? summarizeSelection(
          s,
          this.market.owned(),
          this.market.listings(),
          this.auth.user()?.id,
          Date.now(),
        )
      : null;
  });
  /** da li korisnik ima dovoljno kredita za izabranu cenu (nepoznato dok se krediti ne učitaju) */
  protected readonly affordable = computed(() => {
    const q = this.market.quote();
    const balance = this.wallet.balance();
    return !q || balance === null || balance >= q.total;
  });

  /** kupovina: izbor je u granicama, bez svojih i nedostupnih piksela, a cena je stigla */
  protected readonly canBuy = computed(() => {
    const q = this.market.quote();
    const sum = this.summary();
    return (
      !!q &&
      !!sum &&
      q.available &&
      sum.mine === 0 &&
      sum.locked === 0 &&
      !this.tooLarge() &&
      this.affordable() &&
      !this.market.busy()
    );
  });
  /** prodaja i skidanje: svi pikseli u izboru su moji */
  protected readonly allMine = computed(() => {
    const sum = this.summary();
    const size = this.size();
    return !!sum && !!size && sum.mine === size.area && !this.tooLarge();
  });
  protected readonly canList = computed(
    () => this.allMine() && this.priceValid() && !this.market.busy(),
  );
  protected readonly canUnlist = computed(() => this.allMine() && !this.market.busy());

  protected setPrice(event: Event): void {
    this.price.set(Number((event.target as HTMLInputElement).value));
  }

  protected async buy(): Promise<void> {
    const res = await this.market.buy();
    if (res) {
      const ttl = formatDuration(res.expiresAt - Date.now());
      const from = res.fromUsers > 0 ? ` (od toga ${res.fromUsers} od korisnika)` : '';
      this.snack.open(
        `Kupio si ${res.pixels} piksela${from} za ${res.total} kr. Vlasništvo traje ${ttl}.`,
        'U redu',
        { duration: 5000 },
      );
    }
  }

  protected async list(): Promise<void> {
    const price = this.price();
    const pixels = await this.market.list(price);
    if (pixels !== null) {
      this.snack.open(`Na prodaju: ${pixels} piksela po ${price} kr.`, 'U redu', {
        duration: 4000,
      });
    }
  }

  protected async unlist(): Promise<void> {
    const pixels = await this.market.unlist();
    if (pixels !== null) {
      this.snack.open(`Skinuto sa prodaje: ${pixels} piksela.`, 'U redu', { duration: 4000 });
    }
  }
}
