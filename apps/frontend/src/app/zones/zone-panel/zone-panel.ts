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
import { ZONE_DURATIONS_MIN, type ZoneDurationMinutes } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { CanvasService } from '../../canvas/canvas';
import { ZonesStore } from '../zones.store';
import { formatRemaining, rectArea, rectHeight, rectWidth, remainingMs } from '../zone-logic';

/** kontrole zona u doku (samo prijavljeni): zaključavanje izborom na platnu i otključavanje */
@Component({
  selector: 'app-zone-panel',
  imports: [MatButton, MatButtonToggle, MatButtonToggleGroup],
  templateUrl: './zone-panel.html',
  styleUrl: './zone-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZonePanel {
  protected readonly zones = inject(ZonesStore);
  private readonly auth = inject(AuthStore);
  private readonly canvas = inject(CanvasService);

  protected readonly durations = ZONE_DURATIONS_MIN;
  protected readonly maxArea = computed(() => this.canvas.config()?.zoneMaxArea ?? null);
  /** moja aktivna zona (najviše jedna) */
  protected readonly myZone = computed(() => {
    const id = this.auth.user()?.id;
    return this.zones.zones().find((z) => z.ownerId === id) ?? null;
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

  private readonly now = signal(Date.now());
  protected readonly myRemaining = computed(() => {
    const z = this.myZone();
    return z ? formatRemaining(remainingMs(z.expiresAt, this.now())) : '';
  });

  constructor() {
    effect((onCleanup) => {
      if (!this.myZone()) return;
      const id = setInterval(() => this.now.set(Date.now()), 1000);
      onCleanup(() => clearInterval(id));
    });
  }

  protected setDuration(value: ZoneDurationMinutes): void {
    this.zones.setDuration(value);
  }

  protected async unlockMine(): Promise<void> {
    const z = this.myZone();
    if (z) await this.zones.unlock(z.id);
  }
}
