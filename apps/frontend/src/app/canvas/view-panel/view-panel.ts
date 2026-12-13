import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, model } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { PALETTE } from '@pixelboard/shared';
import {
  REPLAY_SPEEDS,
  REPLAY_WINDOWS,
  type ReplaySpeed,
  type ReplayWindowId,
} from '../../replay/replay-logic';
import { ReplayStore } from '../../replay/replay.store';
import { HEAT_STOPS } from '../../stats/heatmap-logic';
import { barHeights, topColors } from '../../stats/stats-logic';
import { StatsStore, utcToday } from '../../stats/stats.store';

const HOURS = 24;
const BAR_MAX_PX = 64;
const TOP_COLORS = 5;

@Component({
  selector: 'app-view-panel',
  imports: [
    DatePipe,
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatProgressBar,
    MatSlideToggle,
  ],
  templateUrl: './view-panel.html',
  styleUrl: './view-panel.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ViewPanel {
  protected readonly stats = inject(StatsStore);
  protected readonly replay = inject(ReplayStore);
  protected readonly speeds = REPLAY_SPEEDS;
  protected readonly windows = REPLAY_WINDOWS;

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

  protected toggleReplay(): void {
    if (!this.replay.active()) void this.replay.start();
    else if (this.replay.playing()) this.replay.pause();
    else this.replay.play();
  }

  protected setSpeed(speed: ReplaySpeed): void {
    this.replay.setSpeed(speed);
  }

  protected setWindow(id: ReplayWindowId): void {
    this.replay.setWindow(id);
  }

  protected onSeek(event: Event): void {
    void this.replay.seek(Number((event.target as HTMLInputElement).value));
  }
}
