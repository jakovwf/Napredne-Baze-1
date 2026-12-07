import { inject } from '@angular/core';
import type { ActivityResponse, ColorUsageResponse, HeatmapResponse } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { StatsApi } from './stats-api';

const HOUR = 3_600_000;

/** današnji dan (UTC) kao YYYY-MM-DD, isto kao na serveru */
export function utcToday(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

interface StatsState {
  heatmap: HeatmapResponse | null;
  activity: ActivityResponse | null;
  colors: ColorUsageResponse | null;
  /** opseg grafika aktivnosti u satima (24 ili 168) */
  activityHours: 24 | 168;
  day: string;
  error: string | null;
}

const initialState: StatsState = {
  heatmap: null,
  activity: null,
  colors: null,
  activityHours: 24,
  day: utcToday(),
  error: null,
};

/** statistika: tri nezavisna prikaza, svaki sa svojim učitavanjem */
export const StatsStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, api = inject(StatsApi)) => {
    const fail = () => patchState(store, { error: 'Statistika nije učitana, pokušaj ponovo.' });

    async function loadHeatmap(): Promise<void> {
      try {
        patchState(store, { heatmap: await api.heatmap() });
      } catch {
        fail();
      }
    }

    async function loadActivity(hours: 24 | 168 = store.activityHours()): Promise<void> {
      patchState(store, { activityHours: hours });
      const to = Date.now();
      try {
        const activity = await api.activity(to - hours * HOUR, to);
        if (store.activityHours() === hours) patchState(store, { activity });
      } catch {
        fail();
      }
    }

    async function loadColors(day: string = store.day()): Promise<void> {
      patchState(store, { day });
      try {
        const colors = await api.colors(day);
        if (store.day() === day) patchState(store, { colors });
      } catch {
        fail();
      }
    }

    return {
      loadHeatmap,
      loadActivity,
      loadColors,
      async loadAll(): Promise<void> {
        patchState(store, { error: null });
        await Promise.all([loadHeatmap(), loadActivity(), loadColors()]);
      },
    };
  }),
);
