import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { DatePipe } from '@angular/common';
import { MatDialog } from '@angular/material/dialog';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSnackBar } from '@angular/material/snack-bar';
import { PALETTE } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { SocketService } from '../../core/socket/socket';
import { CanvasService } from '../../canvas/canvas';
import { CanvasView, PixelPos } from '../../canvas/canvas-view/canvas-view';
import { CooldownStore } from '../../canvas/cooldown.store';
import { CanvasMode, SidePanel } from '../../canvas/side-panel/side-panel';
import { HeatmapLayer } from '../../stats/heatmap-layer/heatmap-layer';
import { ReplayLayer } from '../../replay/replay-layer/replay-layer';
import { ReplayStore } from '../../replay/replay.store';
import { PixelHistoryDialog } from '../../canvas/pixel-history-dialog/pixel-history-dialog';
import { placeErrorMessage } from '../../canvas/place-errors';
import { ChatPanel } from '../../chat/chat-panel/chat-panel';
import { ZoneLayer } from '../../zones/zone-layer/zone-layer';
import { ZonesStore } from '../../zones/zones.store';
import { WalletStore } from '../../wallet/wallet.store';
import { formatRemaining, remainingMs, zoneAt } from '../../zones/zone-logic';
import type { Zone } from '@pixelboard/shared';
import type { Rect } from '../../zones/zone-logic';

interface HoverInfo {
  x: number;
  y: number;
  color: number;
}

@Component({
  selector: 'app-canvas-page',
  imports: [
    CanvasView,
    SidePanel,
    ChatPanel,
    ZoneLayer,
    HeatmapLayer,
    ReplayLayer,
    DatePipe,
    MatProgressBar,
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
  private readonly wallet = inject(WalletStore);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(MatSnackBar);
  protected readonly replay = inject(ReplayStore);

  protected readonly palette = computed(() => this.canvas.config()?.palette ?? PALETTE);
  protected readonly selectedColor = signal(5);
  protected readonly hover = signal<HoverInfo | null>(null);
  protected readonly infoMode = signal(false);
  protected readonly mode = signal<CanvasMode>('paint');
  protected readonly heatmapOn = signal(false);
  protected readonly zonesOn = signal(true);

  protected readonly recovering = computed(() => this.socket.status() === 'recovering');

  protected readonly hoverHex = computed(() => {
    const h = this.hover();
    return h ? (this.palette()[h.color] ?? '#000') : '#000';
  });

  protected readonly previewColor = computed(() => {
    const canPaint =
      this.mode() === 'paint' &&
      this.auth.status() === 'authenticated' &&
      !this.infoMode() &&
      !this.zones.selecting();
    return canPaint ? (this.palette()[this.selectedColor()] ?? null) : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.replay.stop());
  }

  protected setMode(mode: CanvasMode): void {
    this.mode.set(mode);
    if (mode === 'view') this.zones.cancelSelecting();
    else this.replay.stop();
  }

  protected onHover(pos: PixelPos | null): void {
    this.hover.set(pos ? { ...pos, color: this.canvas.colorAt(pos.x, pos.y) ?? 0 } : null);
  }

  protected onSelection(rect: Rect): void {
    if (this.zones.selecting()) this.zones.setSelection(rect);
  }

  protected async onPixelClick(pos: PixelPos): Promise<void> {
    if (this.zones.selecting()) return;
    if (this.infoMode() || this.mode() === 'view') return this.openInfo(pos);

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
    const me = this.auth.user();
    const now = Date.now();
    if (me?.role !== 'admin') {
      const locked = zoneAt(this.zones.zones(), pos.x, pos.y, now);
      if (locked && locked.ownerId !== me?.id) {
        this.notify(this.zoneLockedMessage(locked));
        return;
      }
    }

    const res = await this.canvas.place(pos.x, pos.y, this.selectedColor());
    if (res.ok) {
      this.cooldown.startFor(res.cooldownMs);
      if (res.balance !== undefined) this.wallet.set(res.balance);
      return;
    }
    if (res.error === 'COOLDOWN' && res.retryInMs) this.cooldown.startFor(res.retryInMs);
    if (res.error === 'UNAUTHORIZED') this.auth.sessionExpired();
    if (res.error === 'ZONE_LOCKED') {
      const zone = this.zones.zones().find((z) => z.id === res.lockId);
      if (!zone) void this.zones.load();
      this.notify(zone ? this.zoneLockedMessage(zone) : placeErrorMessage('ZONE_LOCKED'));
      return;
    }
    this.notify(placeErrorMessage(res.error, res.retryInMs));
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
