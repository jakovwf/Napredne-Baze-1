import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ActivityResponse, ColorUsageResponse, HeatmapResponse } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class StatsApi {
  private readonly http = inject(HttpClient);

  heatmap(): Promise<HeatmapResponse> {
    return firstValueFrom(this.http.get<HeatmapResponse>('/api/stats/heatmap'));
  }

  activity(from: number, to: number): Promise<ActivityResponse> {
    return firstValueFrom(
      this.http.get<ActivityResponse>('/api/stats/activity', { params: { from, to } }),
    );
  }

  colors(day: string): Promise<ColorUsageResponse> {
    return firstValueFrom(
      this.http.get<ColorUsageResponse>('/api/stats/colors', { params: { day } }),
    );
  }
}
