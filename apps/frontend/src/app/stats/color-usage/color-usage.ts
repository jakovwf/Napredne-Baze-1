import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PALETTE, type ColorUsageResponse } from '@pixelboard/shared';

/** potrošnja boja za dan: horizontalni stubići u bojama palete, redosledom palete */
@Component({
  selector: 'app-color-usage',
  templateUrl: './color-usage.html',
  styleUrl: './color-usage.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ColorUsage {
  readonly data = input.required<ColorUsageResponse>();

  protected readonly rows = computed(() => {
    const uses = this.data().uses;
    const max = Math.max(0, ...uses);
    const total = uses.reduce((a, b) => a + b, 0);
    return {
      total,
      items: uses.map((n, color) => ({
        color,
        hex: PALETTE[color] ?? '#000000',
        uses: n,
        pct: max > 0 ? (n / max) * 100 : 0,
      })),
    };
  });
}
