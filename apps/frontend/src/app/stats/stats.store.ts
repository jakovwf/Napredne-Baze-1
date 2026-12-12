import { inject } from '@angular/core';
import type { ActivityResponse, ColorUsageResponse, HeatmapResponse } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { StatsApi } from './stats-api';

const HOUR = 3_600_000;

export function utcToday(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

interface StatsState {
  heatmap: HeatmapResponse | null;
  activity: ActivityResponse | null;
  colors: ColorUsageResponse | null;
  error: string | null;
}

const initialState: StatsState = { heatmap: null, activity: null, colors: null, error: null };

export const StatsStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, api = inject(StatsApi)) => {
    const fail = () => patchState(store, { error: 'Statistika nije učitana, pokušaj ponovo.' });

    return {
      async loadHeatmap(): Promise<void> {
        try {
          patchState(store, { heatmap: await api.heatmap(), error: null });
        } catch {
          fail();
        }
      },
      async loadActivity(hours: number): Promise<void> {
        const to = Date.now();
        try {
          patchState(store, { activity: await api.activity(to - hours * HOUR, to), error: null });
        } catch {
          fail();
        }
      },
      async loadColors(day: string): Promise<void> {
        try {
          patchState(store, { colors: await api.colors(day), error: null });
        } catch {
          fail();
        }
      },
    };
  }),
);
