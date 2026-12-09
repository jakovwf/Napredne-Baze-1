import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterLink } from '@angular/router';
import { PALETTE } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/socket/socket';
import { CanvasService } from '../../canvas/canvas';
import { CanvasView, PixelPos } from '../../canvas/canvas-view/canvas-view';
import { CooldownBadge } from '../../canvas/cooldown-badge/cooldown-badge';
import { CooldownStore } from '../../canvas/cooldown.store';
import { Palette } from '../../canvas/palette/palette';
import { PixelHistoryDialog } from '../../canvas/pixel-history-dialog/pixel-history-dialog';
import { placeErrorMessage } from '../../canvas/place-errors';
import { ChatPanel } from '../../chat/chat-panel/chat-panel';
import { ZoneLayer } from '../../zones/zone-layer/zone-layer';
import { ZonePanel } from '../../zones/zone-panel/zone-panel';
import { ZonesStore } from '../../zones/zones.store';
import { WalletStore } from '../../market/wallet.store';
import { MarketLayer } from '../../market/market-layer/market-layer';
import { MarketPanel } from '../../market/market-panel/market-panel';
import { MarketStore } from '../../market/market.store';
import { formatDuration, ownerAt, pixelKey } from '../../market/market-logic';
import { formatRemaining, remainingMs, zoneAt } from '../../zones/zone-logic';
import type { Zone } from '@pixelboard/shared';
import type { Rect } from '../../zones/zone-logic';

interface HoverInfo {
  x: number;
  y: number;
  color: number;
}

/** glavna stranica: platno uživo, chat, paleta i cooldown (prijavljeni) ili poziv na prijavu (gosti) */
@Component({
  selector: 'app-canvas-page',
  imports: [
    CanvasView,
    Palette,
    CooldownBadge,
    ChatPanel,
    ZoneLayer,
    ZonePanel,
    MarketLayer,
    MarketPanel,
    MatButton,
    MatProgressBar,
    RouterLink,
  ],
  templateUrl: './canvas-page.html',
  styleUrl: './canvas-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CanvasPage {
  protected readonly auth = inject(AuthStore);
  protected readonly canvas = inject(CanvasService);
  protected readonly socket = inject(SocketService);
  protected readonly cooldown = inject(CooldownStore);
  protected readonly zones = inject(ZonesStore);
  protected readonly market = inject(MarketStore);
  private readonly wallet = inject(WalletStore);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);

  protected readonly palette = computed(() => this.canvas.config()?.palette ?? PALETTE);
  protected readonly selectedColor = signal(5);
  protected readonly hover = signal<HoverInfo | null>(null);
  /** u info modu klik otvara istoriju piksela umesto bojenja */
  protected readonly infoMode = signal(false);

  /** true dok traje oporavak platna */
  protected readonly recovering = computed(() => this.socket.status() === 'recovering');

  protected readonly hoverHex = computed(() => {
    const h = this.hover();
    return h ? (this.palette()[h.color] ?? '#000') : '#000';
  });

  /** režim izbora na platnu: zona ili kupovina piksela */
  protected readonly selectMode = computed(() => this.zones.selecting() || this.market.selecting());

  /** vlasnik piksela ispod kursora, ako ga neko poseduje */
  protected readonly hoverOwner = computed(() => {
    const h = this.hover();
    const owner = h ? ownerAt(this.market.owned(), h.x, h.y, Date.now()) : undefined;
    const listed = h ? this.market.listings()[pixelKey(h.x, h.y)] : undefined;
    return owner
      ? {
          name: owner.ownerName,
          left: formatDuration(owner.expiresAt - Date.now()),
          price: listed?.price ?? null,
        }
      : null;
  });

  constructor() {
    // izbor zone i izbor za kupovinu se međusobno isključuju (isto prevlačenje po platnu)
    effect(() => {
      if (this.zones.selecting()) this.market.cancelSelecting();
    });
    effect(() => {
      if (this.market.selecting()) this.zones.cancelSelecting();
    });
  }

  protected onHover(pos: PixelPos | null): void {
    this.hover.set(pos ? { ...pos, color: this.canvas.colorAt(pos.x, pos.y) ?? 0 } : null);
  }

  /** prevlačenje po platnu ide u zonu ili u kupovinu, zavisno od aktivnog režima */
  protected onSelection(rect: Rect): void {
    if (this.zones.selecting()) this.zones.setSelection(rect);
    else if (this.market.selecting()) this.market.setSelection(rect);
  }

  protected async onPixelClick(pos: PixelPos): Promise<void> {
    if (this.selectMode()) return; // izbor ide kroz (selection)
    if (this.infoMode()) return this.openInfo(pos);

    if (this.auth.status() !== 'authenticated') {
      this.notify(placeErrorMessage('UNAUTHORIZED'));
      return;
    }
    if (this.recovering()) {
      this.notify(placeErrorMessage('NOT_READY'));
      return;
    }
    if (this.cooldown.active()) {
      this.notify(placeErrorMessage('COOLDOWN', this.cooldown.remainingMs()));
      return;
    }
    if (this.canvas.syncState() !== 'ready') return;
    // jasne poruke odmah, bez slanja poteza (server isto proverava). admin boji svuda
    const me = this.auth.user();
    const now = Date.now();
    if (me?.role !== 'admin') {
      // kupljen piksel boji samo vlasnik, a njega tuđa zona ne zaustavlja
      const owner = ownerAt(this.market.owned(), pos.x, pos.y, now);
      if (owner && owner.ownerId !== me?.id) {
        this.notify(this.ownedMessage(owner.ownerName, owner.expiresAt));
        return;
      }
      const locked = owner ? undefined : zoneAt(this.zones.zones(), pos.x, pos.y, now);
      if (locked && locked.ownerId !== me?.id) {
        this.notify(this.zoneLockedMessage(locked));
        return;
      }
    }

    const res = await this.canvas.place(pos.x, pos.y, this.selectedColor());
    if (res.ok) {
      // trajanje dolazi sa servera (za admina je 0), kraj se računa po satu klijenta
      this.cooldown.startFor(res.cooldownMs);
      // novo stanje kredita (potez donosi kredit)
      if (res.balance !== undefined) this.wallet.set(res.balance);
      return;
    }
    if (res.error === 'COOLDOWN' && res.retryInMs) this.cooldown.startFor(res.retryInMs);
    if (res.error === 'UNAUTHORIZED') this.auth.sessionExpired();
    if (res.error === 'ZONE_LOCKED') {
      const zone = this.zones.zones().find((z) => z.id === res.lockId);
      if (!zone) void this.zones.load(); // zona koju klijent još ne zna
      this.notify(zone ? this.zoneLockedMessage(zone) : placeErrorMessage('ZONE_LOCKED'));
      return;
    }
    if (res.error === 'PIXEL_OWNED') {
      void this.market.load(); // klijent nije znao za ovu kupovinu
      this.notify(this.ownedMessage(res.ownerName, res.ownedUntil));
      return;
    }
    this.notify(placeErrorMessage(res.error, res.retryInMs));
  }

  private ownedMessage(ownerName?: string, until?: number): string {
    if (!ownerName || !until) return placeErrorMessage('PIXEL_OWNED');
    return `Ovaj piksel je kupio ${ownerName}, još ${formatDuration(until - Date.now())}.`;
  }

  private zoneLockedMessage(zone: Zone): string {
    const left = formatRemaining(remainingMs(zone.expiresAt, Date.now()));
    return `Ovaj deo platna je zaključao ${zone.ownerName}, još ${left}.`;
  }

  protected openInfo(pos: PixelPos): void {
    this.dialog.open(PixelHistoryDialog, {
      data: { x: pos.x, y: pos.y },
      maxWidth: '95vw',
      autoFocus: false,
    });
  }

  protected toggleInfoMode(): void {
    this.infoMode.update((v) => !v);
  }

  private notify(message: string): void {
    this.snack.open(message, 'U redu', { duration: 3500 });
  }
}
