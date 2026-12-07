import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { REPLAY_HEADERS, type ReplayMovesPage, type ReplayRange } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';

/** početna slika replay-a */
export interface ReplayImage {
  data: Uint8Array;
  width: number;
  height: number;
  /** vreme snapshot-a (0 za praznu sliku) */
  snapshotAt: number;
  /** kursor za prvi potez posle snapshot-a */
  cursor: string;
}

/** HTTP za replay (bez stanja) */
@Injectable({ providedIn: 'root' })
export class ReplayApi {
  private readonly http = inject(HttpClient);

  range(): Promise<ReplayRange> {
    return firstValueFrom(this.http.get<ReplayRange>('/api/replay/range'));
  }

  async snapshot(at: number): Promise<ReplayImage> {
    const res = await firstValueFrom(
      this.http.get('/api/replay/snapshot', {
        params: { at },
        responseType: 'arraybuffer',
        observe: 'response',
      }),
    );
    return {
      data: new Uint8Array(res.body ?? new ArrayBuffer(0)),
      width: Number(res.headers.get('X-Canvas-Width')),
      height: Number(res.headers.get('X-Canvas-Height')),
      snapshotAt: Number(res.headers.get(REPLAY_HEADERS.snapshotAt)),
      cursor: res.headers.get(REPLAY_HEADERS.cursor) ?? '',
    };
  }

  moves(cursor: string, limit?: number): Promise<ReplayMovesPage> {
    let params = new HttpParams().set('cursor', cursor);
    if (limit) params = params.set('limit', limit);
    return firstValueFrom(this.http.get<ReplayMovesPage>('/api/replay/moves', { params }));
  }
}
