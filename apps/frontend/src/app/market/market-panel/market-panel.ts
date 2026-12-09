import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatSnackBar } from '@angular/material/snack-bar';
import { MARKET_MAX_PIXELS_PER_PURCHASE } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { rectArea, rectHeight, rectWidth } from '../../zones/zone-logic';
import { countOwnedBy, formatDuration } from '../market-logic';
import { MINE_FILL, OTHERS_FILL } from '../market-layer/market-layer';
import { MarketStore } from '../market.store';
import { WalletStore } from '../wallet.store';

/**
 * kontrole kupovine u doku (samo prijavljeni, ne admin): izbor pravougaonika na platnu, cena sa
 * servera i potvrda. cena zavisi od heatmape, pa se prikazuje pre kupovine.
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
  protected readonly mineFill = MINE_FILL;
  protected readonly othersFill = OTHERS_FILL;

  protected readonly size = computed(() => {
    const s = this.market.selection();
    return s ? { w: rectWidth(s), h: rectHeight(s), area: rectArea(s) } : null;
  });
  protected readonly tooLarge = computed(() => (this.size()?.area ?? 0) > this.maxPixels);
  protected readonly myCount = computed(() => {
    const id = this.auth.user()?.id;
    return id ? countOwnedBy(this.market.owned(), id) : 0;
  });
  /** da li korisnik ima dovoljno kredita za izabranu cenu (nepoznato dok se krediti ne učitaju) */
  protected readonly affordable = computed(() => {
    const q = this.market.quote();
    const balance = this.wallet.balance();
    return !q || balance === null || balance >= q.total;
  });
  protected readonly canBuy = computed(() => {
    const q = this.market.quote();
    return (
      !!q && q.available && !this.tooLarge() && this.affordable() && !this.market.buying()
    );
  });

  protected async buy(): Promise<void> {
    const res = await this.market.buy();
    if (res) {
      const ttl = formatDuration(res.expiresAt - Date.now());
      this.snack.open(
        `Kupio si ${res.pixels} piksela za ${res.total} kr. Vlasništvo traje ${ttl}.`,
        'U redu',
        { duration: 5000 },
      );
    }
  }
}
