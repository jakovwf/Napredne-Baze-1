import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject } from '@angular/core';
import {
  ZONE_DURATIONS_MIN,
  type LockZoneRequest,
  type Zone,
  type ZoneDurationMinutes,
  type ZoneErrorBody,
} from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { SocketService } from '../core/socket/socket';
import type { Rect } from './zone-logic';

interface ZonesState {
  /** aktivne zone, sortirane po isteku */
  zones: Zone[];
  /** režim "Zaključaj zonu": prevlačenje po platnu bira pravougaonik */
  selecting: boolean;
  selection: Rect | null;
  duration: ZoneDurationMinutes;
  saving: boolean;
  error: string | null;
}

const initialState: ZonesState = {
  zones: [],
  selecting: false,
  selection: null,
  duration: ZONE_DURATIONS_MIN[0],
  saving: false,
  error: null,
};

/** dodaje ili zamenjuje zonu (po id-u), sortirano po isteku */
export function upsertZone(zones: readonly Zone[], zone: Zone): Zone[] {
  return [...zones.filter((z) => z.id !== zone.id), zone].sort((a, b) => a.expiresAt - b.expiresAt);
}

/** poruka (srpski) za kod greške sa servera */
export function zoneErrorMessage(err: unknown): string {
  if (err instanceof HttpErrorResponse) {
    const code = (err.error as Partial<ZoneErrorBody> | null)?.code;
    switch (code) {
      case 'TOO_LARGE':
        return 'Zona je prevelika.';
      case 'OVERLAP':
        return 'Zona se preklapa sa drugom aktivnom zonom.';
      case 'USER_LIMIT':
        return 'Već imaš aktivnu zonu. Otključaj je ili sačekaj da istekne.';
      case 'TOTAL_LIMIT':
        return 'Trenutno ima previše aktivnih zona, pokušaj kasnije.';
      case 'INVALID_COORDS':
        return 'Zona mora biti unutar platna.';
      case 'NOT_READY':
        return 'Platno se vraća, pokušaj za trenutak.';
      case 'NOT_OWNER':
        return 'Samo vlasnik ili admin može da otključa zonu.';
      case 'NOT_FOUND':
        return 'Zona je već istekla.';
    }
    if (err.status === 401) return 'Prijavi se da zaključaš zonu.';
  }
  return 'Nema veze sa serverom, pokušaj ponovo.';
}

/** aktivne zone i režim izbora (NgRx SignalStore, piše se ručno jer nema schematic-a) */
export const ZonesStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withMethods((store, http = inject(HttpClient), socket = inject(SocketService)) => {
    let started = false;

    /** aktivne zone sa servera; greška ostavlja postojeće */
    async function load(): Promise<void> {
      try {
        const zones = await firstValueFrom(http.get<Zone[]>('/api/zones'));
        patchState(store, { zones: [...zones].sort((a, b) => a.expiresAt - b.expiresAt) });
      } catch {
        // sledeće povezivanje ponovo učitava
      }
    }

    function cancelSelecting(): void {
      patchState(store, { selecting: false, selection: null, error: null });
    }

    return {
      /** pretplata na socket; poziva se jednom pri pokretanju, pre connect() */
      start(): void {
        if (started) return;
        started = true;
        socket.zoneLocked$.subscribe((zone) =>
          patchState(store, { zones: upsertZone(store.zones(), zone) }),
        );
        socket.zoneReleased$.subscribe(({ id }) =>
          patchState(store, { zones: store.zones().filter((z) => z.id !== id) }),
        );
        // posle svakog (re)povezivanja i posle oporavka platna (zone su vraćene iz Cassandre)
        socket.connect$.subscribe(() => void load());
        socket.statusChange$.subscribe(({ from, to }) => {
          if (from === 'recovering' && to === 'ready') void load();
        });
      },

      load,

      /** zone čiji je istek prošao (zone:released kasni do sekunde) */
      dropExpired(now: number): void {
        if (store.zones().some((z) => z.expiresAt <= now)) {
          patchState(store, { zones: store.zones().filter((z) => z.expiresAt > now) });
        }
      },

      startSelecting(): void {
        patchState(store, { selecting: true, selection: null, error: null });
      },

      cancelSelecting,

      setSelection(selection: Rect | null): void {
        patchState(store, { selection, error: null });
      },

      setDuration(duration: ZoneDurationMinutes): void {
        patchState(store, { duration });
      },

      /** šalje izabranu zonu; uspeh izlazi iz režima izbora (zona stiže i kao zone:locked) */
      async lock(): Promise<boolean> {
        const r = store.selection();
        if (!r || store.saving()) return false;
        patchState(store, { saving: true, error: null });
        const body: LockZoneRequest = { ...r, durationMinutes: store.duration() };
        try {
          const zone = await firstValueFrom(http.post<Zone>('/api/zones', body));
          patchState(store, {
            zones: upsertZone(store.zones(), zone),
            saving: false,
            selecting: false,
            selection: null,
          });
          return true;
        } catch (err) {
          patchState(store, { saving: false, error: zoneErrorMessage(err) });
          return false;
        }
      },

      async unlock(id: string): Promise<boolean> {
        patchState(store, { saving: true, error: null });
        try {
          await firstValueFrom(http.delete<void>(`/api/zones/${id}`));
          patchState(store, { zones: store.zones().filter((z) => z.id !== id), saving: false });
          return true;
        } catch (err) {
          patchState(store, { saving: false, error: zoneErrorMessage(err) });
          return false;
        }
      },

      clearError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
