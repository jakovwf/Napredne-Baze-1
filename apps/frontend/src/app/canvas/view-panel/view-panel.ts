import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { PALETTE } from '@pixelboard/shared';
import { HEAT_STOPS } from '../../stats/heatmap-logic';
import { barHeights, topColors } from '../../stats/stats-logic';
import { StatsStore, utcToday } from '../../stats/stats.store';

const HOURS = 24;
const BAR_MAX_PX = 64;
const TOP_COLORS = 5;

@Component({
  selector: 'app-view-panel',
  imports: [DatePipe, MatSlideToggle],
  templateUrl: './view-panel.html',
  styleUrl: './view-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ViewPanel {
  protected readonly stats = inject(StatsStore);

  readonly heatmapOn = model.required<boolean>();
  readonly zonesOn = model.required<boolean>();

  protected readonly legend = HEAT_STOPS.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`);
  protected readonly bars = computed(() => {
    const hours = this.stats.activity()?.hours.slice(-HOURS) ?? [];
    const heights = barHeights(hours, BAR_MAX_PX);
    return hours.map((h, i) => ({ ...h, height: heights[i] }));
  });
  protected readonly colors = computed(() =>
    topColors(this.stats.colors()?.uses ?? [], TOP_COLORS).map((c) => ({
      ...c,
      hex: PALETTE[c.color] ?? '#000000',
    })),
  );

  constructor() {
    void this.stats.loadActivity(HOURS);
    void this.stats.loadColors(utcToday());
  }
}
