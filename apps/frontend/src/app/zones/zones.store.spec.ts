import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { CanvasStatus, Zone, ZoneReleasedPayload } from '@pixelboard/shared';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { SocketService } from '../core/socket/socket';
import { ZonesStore, upsertZone } from './zones.store';

const zone = (id: string, expiresAt: number, ownerId = 'u1'): Zone => ({
  id,
  ownerId,
  ownerName: 'pera',
  x1: 0,
  y1: 0,
  x2: 4,
  y2: 4,
  lockedAt: 0,
  expiresAt,
});

describe('upsertZone', () => {
  it('dodaje ili zamenjuje po id-u, sortirano po isteku', () => {
    const list = upsertZone([zone('a', 300), zone('b', 100)], zone('c', 200));
    expect(list.map((z) => z.id)).toEqual(['b', 'c', 'a']);
    expect(upsertZone(list, zone('a', 50)).map((z) => z.id)).toEqual(['a', 'b', 'c']);
  });
});

describe('ZonesStore', () => {
  const socket = {
    zoneLocked$: new Subject<Zone>(),
    zoneReleased$: new Subject<ZoneReleasedPayload>(),
    connect$: new Subject<void>(),
    statusChange$: new Subject<{ from: CanvasStatus; to: CanvasStatus }>(),
  };
  let http: HttpTestingController;
  let store: InstanceType<typeof ZonesStore>;

  beforeEach(() => {
    socket.zoneLocked$ = new Subject();
    socket.zoneReleased$ = new Subject();
    socket.connect$ = new Subject();
    socket.statusChange$ = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SocketService, useValue: socket },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ZonesStore);
    store.start();
  });

  afterEach(() => http.verify());

  it('pri povezivanju učitava aktivne zone; zone:locked dodaje, zone:released uklanja', async () => {
    socket.connect$.next();
    http.expectOne('/api/zones').flush([zone('b', 200), zone('a', 100)]);
    await vi.waitFor(() => expect(store.zones()).toHaveLength(2));
    expect(store.zones().map((z) => z.id)).toEqual(['a', 'b']);

    socket.zoneLocked$.next(zone('c', 150, 'u2'));
    expect(store.zones().map((z) => z.id)).toEqual(['a', 'c', 'b']);
    socket.zoneReleased$.next({ id: 'a', reason: 'expired' });
    expect(store.zones().map((z) => z.id)).toEqual(['c', 'b']);
  });

  it('posle oporavka platna (recovering → ready) ponovo učitava zone', async () => {
    socket.statusChange$.next({ from: 'ready', to: 'recovering' });
    http.expectNone('/api/zones');
    socket.statusChange$.next({ from: 'recovering', to: 'ready' });
    http.expectOne('/api/zones').flush([zone('r', 500)]);
    await vi.waitFor(() => expect(store.zones().map((z) => z.id)).toEqual(['r']));
  });

  it('režim izbora: lock šalje izbor i trajanje, uspeh izlazi iz režima', async () => {
    store.startSelecting();
    expect(store.selecting()).toBe(true);
    store.setSelection({ x1: 1, y1: 2, x2: 3, y2: 4 });
    store.setDuration(5);

    const p = store.lock();
    const req = http.expectOne('/api/zones');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ x1: 1, y1: 2, x2: 3, y2: 4, durationMinutes: 5 });
    req.flush({ zone: zone('n', 999), balance: null });
    expect(await p).toBe(true);
    expect(store.selecting()).toBe(false);
    expect(store.selection()).toBeNull();
    expect(store.zones().map((z) => z.id)).toEqual(['n']);
  });

  it('greška sa servera ostaje u režimu izbora i daje poruku', async () => {
    store.startSelecting();
    store.setSelection({ x1: 0, y1: 0, x2: 1, y2: 1 });
    const p = store.lock();
    http
      .expectOne('/api/zones')
      .flush(
        { statusCode: 409, code: 'OVERLAP', message: 'x' },
        { status: 409, statusText: 'Conflict' },
      );
    expect(await p).toBe(false);
    expect(store.selecting()).toBe(true);
    expect(store.error()).toBe('Zona se preklapa sa drugom aktivnom zonom.');

    const again = store.lock();
    http
      .expectOne('/api/zones')
      .flush(
        { statusCode: 409, code: 'USER_LIMIT', message: 'x' },
        { status: 409, statusText: 'Conflict' },
      );
    await again;
    expect(store.error()).toBe('Već imaš aktivnu zonu. Otključaj je ili sačekaj da istekne.');
  });

  it('lock bez izbora ne šalje ništa; cancelSelecting briše izbor', async () => {
    store.startSelecting();
    expect(await store.lock()).toBe(false);
    store.setSelection({ x1: 0, y1: 0, x2: 1, y2: 1 });
    store.cancelSelecting();
    expect(store.selecting()).toBe(false);
    expect(store.selection()).toBeNull();
  });

  it('unlock šalje DELETE i uklanja zonu; dropExpired uklanja istekle', async () => {
    socket.zoneLocked$.next(zone('a', 100));
    socket.zoneLocked$.next(zone('b', 5000));
    const p = store.unlock('b');
    const req = http.expectOne('/api/zones/b');
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    expect(await p).toBe(true);
    expect(store.zones().map((z) => z.id)).toEqual(['a']);

    store.dropExpired(100);
    expect(store.zones()).toEqual([]);
  });
});
