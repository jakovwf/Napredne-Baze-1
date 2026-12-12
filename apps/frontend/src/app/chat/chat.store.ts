import { HttpClient } from '@angular/common/http';
import { inject } from '@angular/core';
import { CHAT_MAX_LENGTH, type ChatMessagePayload, type ChatSendError } from '@pixelboard/shared';
import { patchState, signalStore, withMethods, withState } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';
import { SocketService } from '../core/socket/socket';

export const CHAT_MAX_KEPT = 200;

interface ChatState {
  messages: ChatMessagePayload[];
  open: boolean;
  unread: number;
  sending: boolean;
  error: string | null;
}

export function compareStreamIds(a: string, b: string): number {
  const [am, as] = a.split('-').map(Number);
  const [bm, bs] = b.split('-').map(Number);
  return am - bm || as - bs;
}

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

export const ChatStore = signalStore(
  { providedIn: 'root' },
  withState<ChatState>({ messages: [], open: false, unread: 0, sending: false, error: null }),
  withMethods((store, http = inject(HttpClient), socket = inject(SocketService)) => {
    let started = false;

    async function loadRecent(): Promise<void> {
      const recent = await firstValueFrom(
        http.get<ChatMessagePayload[]>('/api/chat/recent'),
      ).catch(() => null);
      if (recent) patchState(store, { messages: mergeMessages(store.messages(), recent) });
    }

    return {
      start(): void {
        if (started) return;
        started = true;
        socket.chatMessage$.subscribe((m) => {
          const seen = store.open() || store.messages().some((x) => x.id === m.id);
          patchState(store, {
            messages: mergeMessages(store.messages(), [m]),
            unread: seen ? store.unread() : store.unread() + 1,
          });
        });
        socket.connect$.subscribe(() => void loadRecent());
      },

      loadRecent,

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
        const open = !store.open();
        patchState(store, { open, unread: open ? 0 : store.unread() });
      },

      setOpen(open: boolean): void {
        patchState(store, { open, unread: open ? 0 : store.unread() });
      },

      clearError(): void {
        patchState(store, { error: null });
      },
    };
  }),
);
