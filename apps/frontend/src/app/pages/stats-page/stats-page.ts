import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { RouterLink } from '@angular/router';
import { ActivityChart } from '../../stats/activity-chart/activity-chart';
import { ColorUsage } from '../../stats/color-usage/color-usage';
import { HeatmapView } from '../../stats/heatmap-view/heatmap-view';
import { StatsStore, utcToday } from '../../stats/stats.store';

/** statistika aktivnosti (javno) */
@Component({
  selector: 'app-stats-page',
  imports: [
    ActivityChart,
    ColorUsage,
    HeatmapView,
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    RouterLink,
  ],
  templateUrl: './stats-page.html',
  styleUrl: './stats-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatsPage {
  protected readonly store = inject(StatsStore);
  protected readonly today = utcToday();

  constructor() {
    void this.store.loadAll();
  }

  protected setHours(hours: 24 | 168): void {
    void this.store.loadActivity(hours);
  }

  protected onDay(event: Event): void {
    const day = (event.target as HTMLInputElement).value;
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) void this.store.loadColors(day);
  }
}
