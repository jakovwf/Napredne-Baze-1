import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ChatMessagePayload } from '@pixelboard/shared';
import { Subject } from 'rxjs';
import { vi } from 'vitest';
import { SocketService } from '../core/socket/socket';
import { CHAT_MAX_KEPT, ChatStore, compareStreamIds, mergeMessages } from './chat.store';

const msg = (id: string, text = id): ChatMessagePayload => ({
  id,
  uid: 'u1',
  username: 'pera',
  text,
  ts: Number(id.split('-')[0]),
});

describe('mergeMessages', () => {
  it('hronološki po ID-u iz stream-a, bez duplikata', () => {
    expect(compareStreamIds('10-1', '9-5')).toBeGreaterThan(0);
    expect(compareStreamIds('10-1', '10-2')).toBeLessThan(0);
    const merged = mergeMessages([msg('10-0'), msg('12-0')], [msg('11-0'), msg('10-0')]);
    expect(merged.map((m) => m.id)).toEqual(['10-0', '11-0', '12-0']);
  });

  it(`čuva najviše ${CHAT_MAX_KEPT} najnovijih`, () => {
    const many = Array.from({ length: CHAT_MAX_KEPT + 5 }, (_, i) => msg(`${i + 1}-0`));
    const merged = mergeMessages([], many);
    expect(merged).toHaveLength(CHAT_MAX_KEPT);
    expect(merged[0].id).toBe('6-0');
  });
});

describe('ChatStore', () => {
  const socket = {
    chatMessage$: new Subject<ChatMessagePayload>(),
    connect$: new Subject<void>(),
    sendChat: vi.fn(),
  };
  let http: HttpTestingController;
  let store: InstanceType<typeof ChatStore>;

  beforeEach(() => {
    socket.chatMessage$ = new Subject();
    socket.connect$ = new Subject();
    socket.sendChat.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: SocketService, useValue: socket },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ChatStore);
    store.start();
  });

  afterEach(() => http.verify());

  it('pri povezivanju učitava poslednje poruke, a nove poruke dodaje na kraj', async () => {
    socket.connect$.next();
    http.expectOne('/api/chat/recent').flush([msg('1-0', 'prva'), msg('2-0', 'druga')]);
    await vi.waitFor(() => expect(store.messages()).toHaveLength(2));

    socket.chatMessage$.next(msg('3-0', 'treća'));
    socket.chatMessage$.next(msg('3-0', 'treća')); // duplikat se ignoriše
    expect(store.messages().map((m) => m.text)).toEqual(['prva', 'druga', 'treća']);
  });

  it('greška pri učitavanju ostavlja chat kakav jeste', async () => {
    socket.chatMessage$.next(msg('5-0'));
    const p = store.loadRecent();
    http.expectOne('/api/chat/recent').flush({}, { status: 500, statusText: 'Error' });
    await p;
    expect(store.messages().map((m) => m.id)).toEqual(['5-0']);
  });

  it('send: trim i uspeh bez greške', async () => {
    socket.sendChat.mockResolvedValue({ ok: true });
    expect(await store.send('  zdravo  ')).toBe(true);
    expect(socket.sendChat).toHaveBeenCalledWith('zdravo');
    expect(store.error()).toBeNull();
    expect(store.sending()).toBe(false);
  });

  it('send: rate limit daje poruku sa sekundama', async () => {
    socket.sendChat.mockResolvedValue({ ok: false, error: 'RATE_LIMITED', retryInMs: 6200 });
    expect(await store.send('hej')).toBe(false);
    expect(store.error()).toBe('Previše poruka. Pokušaj ponovo za 7 s.');
  });

  it('send: prazna ili predugačka poruka se ne šalje', async () => {
    expect(await store.send('   ')).toBe(false);
    expect(await store.send('x'.repeat(201))).toBe(false);
    expect(socket.sendChat).not.toHaveBeenCalled();
    expect(store.error()).toBe('Poruka mora imati od 1 do 200 karaktera.');
  });

  it('send: prekinuta veza daje poruku o mreži', async () => {
    socket.sendChat.mockRejectedValue(new Error('not-connected'));
    expect(await store.send('hej')).toBe(false);
    expect(store.error()).toBe('Veza sa serverom nije dostupna.');
  });

  it('toggle otvara i zatvara panel', () => {
    expect(store.open()).toBe(false);
    store.toggle();
    expect(store.open()).toBe(true);
    store.setOpen(false);
    expect(store.open()).toBe(false);
  });
});
