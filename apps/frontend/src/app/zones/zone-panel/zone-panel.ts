import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatMenu, MatMenuItem, MatMenuTrigger } from '@angular/material/menu';
import {
  ZONE_DURATIONS_MIN,
  zoneCost,
  type Zone,
  type ZoneDurationMinutes,
} from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { CanvasService } from '../../canvas/canvas';
import { WalletStore } from '../../wallet/wallet.store';
import { ZonesStore } from '../zones.store';
import { formatRemaining, rectArea, rectHeight, rectWidth, remainingMs } from '../zone-logic';

@Component({
  selector: 'app-zone-panel',
  imports: [
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
  ],
  templateUrl: './zone-panel.html',
  styleUrl: './zone-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZonePanel {
  protected readonly zones = inject(ZonesStore);
  protected readonly wallet = inject(WalletStore);
  private readonly auth = inject(AuthStore);
  private readonly canvas = inject(CanvasService);

  protected readonly durations = ZONE_DURATIONS_MIN;
  protected readonly maxArea = computed(() => this.canvas.config()?.zoneMaxArea ?? null);
  protected readonly isAdmin = computed(() => this.auth.user()?.role === 'admin');
  protected readonly myZones = computed(() => {
    const id = this.auth.user()?.id;
    return this.zones.zones().filter((z) => z.ownerId === id);
  });
  protected readonly myZone = computed(() => this.myZones()[0] ?? null);
  protected readonly otherZones = computed(() => {
    if (!this.isAdmin()) return [];
    const id = this.auth.user()?.id;
    return this.zones.zones().filter((z) => z.ownerId !== id);
  });
  protected readonly extendingId = signal<string | null>(null);
  protected readonly extending = computed(() => {
    const id = this.extendingId();
    return this.zones.zones().find((z) => z.id === id) ?? null;
  });
  protected readonly size = computed(() => {
    const s = this.zones.selection();
    return s ? { w: rectWidth(s), h: rectHeight(s), area: rectArea(s) } : null;
  });
  protected readonly tooLarge = computed(() => {
    const size = this.size();
    const max = this.maxArea();
    return !!size && max !== null && size.area > max;
  });
  protected readonly cost = computed(() => {
    const zone = this.extending();
    const area = zone ? rectArea(zone) : this.size()?.area;
    return area && !this.isAdmin() ? zoneCost(area, this.zones.duration()) : null;
  });
  protected readonly tooExpensive = computed(() => {
    const cost = this.cost();
    const balance = this.wallet.balance();
    return cost !== null && balance !== null && cost > balance;
  });

  private readonly now = signal(Date.now());
  protected readonly myRemaining = computed(() => {
    const z = this.myZone();
    return z ? this.remaining(z) : '';
  });

  constructor() {
    effect((onCleanup) => {
      if (this.myZones().length === 0 && this.otherZones().length === 0) return;
      const id = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(id));
    });
  }

  protected remaining(z: Zone): string {
    return formatRemaining(remainingMs(z.expiresAt, this.now()));
  }

  protected setDuration(value: ZoneDurationMinutes): void {
    this.zones.setDuration(value);
  }

  protected startExtending(zone: Zone): void {
    this.zones.clearError();
    this.extendingId.set(zone.id);
  }

  protected cancelExtending(): void {
    this.zones.clearError();
    this.extendingId.set(null);
  }

  protected async confirmExtend(zone: Zone): Promise<void> {
    if (await this.zones.extend(zone.id)) this.extendingId.set(null);
  }

  protected async unlockMine(): Promise<void> {
    const z = this.myZone();
    if (z) await this.zones.unlock(z.id);
  }
}
