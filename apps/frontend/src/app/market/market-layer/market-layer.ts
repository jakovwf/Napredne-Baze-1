import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { MARKET_MAX_PIXELS_PER_PURCHASE, rectArea } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { CanvasService } from '../../canvas/canvas';
import { MarketStore } from '../market.store';

/** boje označenih piksela: moji i tuđi (deli ih i legenda u panelu) */
export const MINE_FILL = 'rgba(124, 77, 255, 0.5)';
export const OTHERS_FILL = 'rgba(255, 193, 7, 0.45)';

/**
 * kupljeni pikseli i izbor za kupovinu, preko platna. stoji unutar stage-a CanvasView-a, pa su
 * koordinate u pikselima platna. kupljeni pikseli se crtaju na providnom <canvas>-u iste veličine
 * kao platno (jedan piksel = jedan piksel), pa broj piksela ne utiče na broj DOM elemenata.
 */
@Component({
  selector: 'app-market-layer',
  templateUrl: './market-layer.html',
  styleUrl: './market-layer.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MarketLayer {
  protected readonly market = inject(MarketStore);
  private readonly auth = inject(AuthStore);
  private readonly canvas = inject(CanvasService);

  private readonly overlay = viewChild<ElementRef<HTMLCanvasElement>>('overlay');
  protected readonly size = this.canvas.size;

  /** izbor je neupotrebljiv: prevelik ili sadrži kupljen piksel */
  protected readonly invalid = computed(() => {
    const s = this.market.selection();
    if (!s) return false;
    return rectArea(s) > MARKET_MAX_PIXELS_PER_PURCHASE || this.market.quote()?.available === false;
  });

  constructor() {
    // iscrtavanje: pri svakoj promeni kupljenih piksela, korisnika ili veličine platna
    effect(() => {
      const el = this.overlay()?.nativeElement;
      const size = this.size();
      const owned = this.market.owned();
      const me = this.auth.user()?.id;
      if (!el || !size) return;
      // promena dimenzija briše sadržaj, što je ovde i cilj
      el.width = size.width;
      el.height = size.height;
      const ctx = el.getContext('2d');
      if (!ctx) return;
      for (const p of Object.values(owned)) {
        ctx.fillStyle = p.ownerId === me ? MINE_FILL : OTHERS_FILL;
        ctx.fillRect(p.x, p.y, 1, 1);
      }
    });

    // istek vlasništva nema događaj sa servera: klijent sam uklanja istekle piksele
    effect((onCleanup) => {
      if (Object.keys(this.market.owned()).length === 0) return;
      const id = setInterval(() => this.market.dropExpired(Date.now()), 1000);
      onCleanup(() => clearInterval(id));
    });
  }
}
