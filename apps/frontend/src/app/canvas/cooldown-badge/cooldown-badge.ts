import { ChangeDetectionStrategy, Component, effect, inject, signal } from '@angular/core';
import { CooldownStore } from '../cooldown.store';

const SEGMENTS = 10;

@Component({
  selector: 'app-cooldown-badge',
  templateUrl: './cooldown-badge.html',
  styleUrl: './cooldown-badge.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CooldownBadge {
  protected readonly cooldown = inject(CooldownStore);
  protected readonly remaining = signal(0);

  constructor() {
    effect((onCleanup) => {
      if (!this.cooldown.active()) {
        this.remaining.set(0);
        return;
      }
      const tick = () => this.remaining.set(this.cooldown.remainingMs());
      tick();
      const id = setInterval(tick, 100);
      onCleanup(() => clearInterval(id));
    });
  }

  protected readonly segments = Array.from({ length: SEGMENTS }, (_, i) => i);

  protected filled(): number {
    const total = this.cooldown.total();
    return total > 0 ? Math.floor((1 - this.remaining() / total) * SEGMENTS) : 0;
  }

  protected seconds(): string {
    return String(Math.ceil(this.remaining() / 1000));
  }
}
