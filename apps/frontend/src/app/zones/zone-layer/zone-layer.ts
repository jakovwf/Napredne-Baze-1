import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import type { Zone } from '@pixelboard/shared';
import { AuthStore } from '../../core/auth/auth.store';
import { CanvasService } from '../../canvas/canvas';
import { ZonesStore } from '../zones.store';
import { formatRemaining, rectArea, remainingMs } from '../zone-logic';

/**
 * aktivne zone i izbor nove zone, preko platna. stoji unutar stage-a CanvasView-a, pa su
 * koordinate u pikselima platna; debljina okvira i tekst se dele sa --inv-scale (ekranski px).
 */
@Component({
  selector: 'app-zone-layer',
  templateUrl: './zone-layer.html',
  styleUrl: './zone-layer.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZoneLayer {
  protected readonly zones = inject(ZonesStore);
  private readonly auth = inject(AuthStore);
  private readonly canvas = inject(CanvasService);

  /** sat za odbrojavanje; tiče samo dok ima aktivnih zona */
  protected readonly now = signal(Date.now());
  protected readonly myId = computed(() => this.auth.user()?.id ?? null);
  protected readonly selectionTooLarge = computed(() => {
    const s = this.zones.selection();
    const max = this.canvas.config()?.zoneMaxArea;
    return !!s && !!max && rectArea(s) > max;
  });

  constructor() {
    effect((onCleanup) => {
      if (this.zones.zones().length === 0) return;
      const tick = () => {
        const now = Date.now();
        this.now.set(now);
        this.zones.dropExpired(now);
      };
      tick();
      const id = setInterval(tick, 1000);
      onCleanup(() => clearInterval(id));
    });
  }

  protected remaining(z: Zone): string {
    return formatRemaining(remainingMs(z.expiresAt, this.now()));
  }
}
