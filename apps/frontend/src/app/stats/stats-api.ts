import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { ActivityResponse, ColorUsageResponse, HeatmapResponse } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';

/** HTTP za statistiku (bez stanja) */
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

  /** trenutno platno kao podloga heatmape; null dok se platno oporavlja */
  async canvas(): Promise<{ data: Uint8Array; width: number; height: number } | null> {
    try {
      const res = await firstValueFrom(
        this.http.get('/api/canvas', { responseType: 'arraybuffer', observe: 'response' }),
      );
      return {
        data: new Uint8Array(res.body ?? new ArrayBuffer(0)),
        width: Number(res.headers.get('X-Canvas-Width')),
        height: Number(res.headers.get('X-Canvas-Height')),
      };
    } catch {
      return null;
    }
  }
}
