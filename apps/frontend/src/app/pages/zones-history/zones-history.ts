import { DatePipe } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { RouterLink } from '@angular/router';
import type { ZoneHistoryItem, ZoneHistoryPage } from '@pixelboard/shared';
import { firstValueFrom } from 'rxjs';
import { AuthStore } from '../../core/auth/auth.store';

/** trajanje zone u minutima (kako je zaključana) */
export function zoneDurationMin(z: ZoneHistoryItem): number {
  return Math.round((z.expiresAt - z.lockedAt) / 60_000);
}

/** kako se zona završila; bez releasedAt je i dalje aktivna, ili istekla a još neupisana */
export function zoneEndLabel(z: ZoneHistoryItem, now: number): string {
  if (z.releaseReason === 'manual') return 'otključana';
  if (z.releaseReason === 'admin') return 'otključao admin';
  if (z.releaseReason === 'expired' || z.expiresAt <= now) return 'istekla';
  return 'aktivna';
}

/** istorija zona iz Cassandre, od najnovije, uz "Učitaj još" i "Samo moje" */
@Component({
  selector: 'app-zones-history',
  imports: [DatePipe, MatButton, MatProgressBar, MatSlideToggle, RouterLink],
  templateUrl: './zones-history.html',
  styleUrl: './zones-history.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ZonesHistory {
  protected readonly auth = inject(AuthStore);
  private readonly http = inject(HttpClient);

  protected readonly items = signal<ZoneHistoryItem[]>([]);
  protected readonly mine = signal(false);
  protected readonly loading = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly now = Date.now();
  protected readonly durationMin = zoneDurationMin;
  protected readonly endLabel = (z: ZoneHistoryItem) => zoneEndLabel(z, this.now);

  private cursor: string | null = null;
  /** odbacuje odgovor zahteva koji je zastareo (promena prekidača tokom učitavanja) */
  private seq = 0;

  constructor() {
    void this.reload();
  }

  protected async setMine(value: boolean): Promise<void> {
    this.mine.set(value);
    await this.reload();
  }

  private async reload(): Promise<void> {
    this.items.set([]);
    this.cursor = null;
    this.done.set(false);
    await this.loadMore();
  }

  protected async loadMore(): Promise<void> {
    const seq = ++this.seq;
    this.loading.set(true);
    this.error.set(null);
    let params = new HttpParams();
    if (this.cursor) params = params.set('cursor', this.cursor);
    if (this.mine()) params = params.set('mine', 'true');
    try {
      const page = await firstValueFrom(
        this.http.get<ZoneHistoryPage>('/api/zones/history', { params }),
      );
      if (seq !== this.seq) return;
      this.items.update((list) => [...list, ...page.items]);
      this.cursor = page.nextCursor;
      this.done.set(!page.nextCursor);
    } catch {
      if (seq === this.seq) this.error.set('Istorija nije učitana, pokušaj ponovo.');
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }
}
