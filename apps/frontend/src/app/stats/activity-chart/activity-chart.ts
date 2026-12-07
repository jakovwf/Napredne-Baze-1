import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { ActivityResponse } from '@pixelboard/shared';

const VIEW_W = 720;
const VIEW_H = 220;
const PAD = { left: 40, right: 8, top: 10, bottom: 26 };

/** "lepa" gornja granica ose (1, 2, 5 × 10^n) */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}

/** stubičasti grafik poteza po satu (SVG) */
@Component({
  selector: 'app-activity-chart',
  imports: [DatePipe],
  templateUrl: './activity-chart.html',
  styleUrl: './activity-chart.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ActivityChart {
  readonly data = input.required<ActivityResponse>();

  protected readonly viewW = VIEW_W;
  protected readonly viewH = VIEW_H;
  protected readonly pad = PAD;
  protected readonly hovered = signal<number | null>(null);

  protected readonly chart = computed(() => {
    const hours = this.data().hours;
    const top = niceMax(Math.max(0, ...hours.map((h) => h.moves)));
    const plotW = VIEW_W - PAD.left - PAD.right;
    const plotH = VIEW_H - PAD.top - PAD.bottom;
    const slot = plotW / Math.max(1, hours.length);
    // razmak između stubića (najmanje 2 px), stubić najmanje 1 px
    const barW = Math.max(1, slot - Math.max(2, slot * 0.25));
    const labelEvery = hours.length > 48 ? 24 : 6;
    const bars = hours.map((h, i) => {
      const height = (h.moves / top) * plotH;
      return {
        ...h,
        x: PAD.left + i * slot + (slot - barW) / 2,
        slotX: PAD.left + i * slot,
        y: PAD.top + plotH - height,
        height,
        label: new Date(h.hour).getHours() % labelEvery === 0,
      };
    });
    const grid = [0, 0.5, 1].map((f) => ({
      value: Math.round(top * f),
      y: PAD.top + plotH - f * plotH,
    }));
    return { bars, grid, slot, barW, plotH, total: hours.reduce((a, h) => a + h.moves, 0) };
  });

  protected readonly hoveredBar = computed(() => {
    const i = this.hovered();
    return i === null ? null : (this.chart().bars[i] ?? null);
  });
}
