import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { CHAT_MAX_LENGTH, type ChatMessagePayload, type ChatSendError } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { SocketService } from '../core/socket/socket';

/** koliko poruka se najviše drži u memoriji */
export const CHAT_MAX_KEPT = 200;

interface ChatState {
  messages: ChatMessagePayload[];
  open: boolean;
  sending: boolean;
  error: string | null;
}

/** poredi ID-eve poruka iz stream-a (<ms>-<seq>) hronološki */
export function compareStreamIds(a: string, b: string): number {
  const [am, as] = a.split('-').map(Number);
  const [bm, bs] = b.split('-').map(Number);
  return am - bm || as - bs;
}

/** spaja poruke bez duplikata (po ID-u), hronološki, najviše CHAT_MAX_KEPT poslednjih */
export function mergeMessages(
  current: ChatMessagePayload[],
  incoming: ChatMessagePayload[],
): ChatMessagePayload[] {
  const byId = new Map<string, ChatMessagePayload>();
  for (const m of [...current, ...incoming]) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => compareStreamIds(a.id, b.id)).slice(-CHAT_MAX_KEPT);
}

export function chatErrorMessage(error: ChatSendError | 'NETWORK', retryInMs?: number): string {
  switch (error) {
    case 'RATE_LIMITED':
      return `Previše poruka. Pokušaj ponovo za ${Math.max(1, Math.ceil((retryInMs ?? 0) / 1000))} s.`;
    case 'INVALID':
      return `Poruka mora imati od 1 do ${CHAT_MAX_LENGTH} karaktera.`;
    case 'UNAUTHORIZED':
      return 'Prijavi se da pišeš u chatu.';
    default:
      return 'Veza sa serverom nije dostupna.';
  }
}

/** live chat (NgRx SignalStore, piše se ručno jer nema schematic-a) */
export const ChatStore = signalStore(
  { providedIn: 'root' },
  withState<ChatState>({ messages: [], open: false, sending: false, error: null }),
  withMethods((store, http = inject(HttpClient), socket = inject(SocketService)) => {
    let started = false;

    /** poslednjih 50 poruka; greška ostavlja chat kakav jeste */
    async function loadRecent(): Promise<void> {
      try {
        const recent = await firstValueFrom(http.get<ChatMessagePayload[]>('/api/chat/recent'));
        patchState(store, { messages: mergeMessages(store.messages(), recent) });
      } catch {
        // bez istorije, nove poruke i dalje stižu
      }
    }

    return {
      /** pretplata na socket; poziva se jednom pri pokretanju, pre connect() */
      start(): void {
        if (started) return;
        started = true;
        socket.chatMessage$.subscribe((m) =>
          patchState(store, { messages: mergeMessages(store.messages(), [m]) }),
        );
        // posle svakog (re)povezivanja: i poruke propuštene dok veza nije radila
        socket.connect$.subscribe(() => void loadRecent());
      },

      loadRecent,

      /** vraća true ako je server prihvatio poruku; poruka stiže nazad kao chat:message */
      async send(text: string): Promise<boolean> {
        const trimmed = text.trim();
        if (trimmed.length < 1 || trimmed.length > CHAT_MAX_LENGTH) {
          patchState(store, { error: chatErrorMessage('INVALID') });
          return false;
        }
        patchState(store, { sending: true, error: null });
        try {
          const ack = await socket.sendChat(trimmed);
          if (ack.ok) {
            patchState(store, { sending: false });
            return true;
          }
          patchState(store, { sending: false, error: chatErrorMessage(ack.error, ack.retryInMs) });
        } catch {
          patchState(store, { sending: false, error: chatErrorMessage('NETWORK') });
        }
        return false;
      },

      toggle(): void {
        patchState(store, { open: !store.open() });
      },

      setOpen(open: boolean): void {
        patchState(store, { open });
      },

      clearError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
