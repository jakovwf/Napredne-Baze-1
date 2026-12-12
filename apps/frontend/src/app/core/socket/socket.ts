import { Injectable, signal } from '@angular/core';
import type {
  CanvasStatus,
  ChatMessagePayload,
  ChatSendAck,
  ClientToServerEvents,
  PixelBatchPayload,
  PixelPlaceAck,
  PixelPlacePayload,
  ServerToClientEvents,
  Zone,
  ZoneReleasedPayload,
} from '@pixelboard/shared';
import { Subject } from 'rxjs';
import { Socket, io } from 'socket.io-client';

type PixelSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

const ACK_TIMEOUT_MS = 8000;

@Injectable({ providedIn: 'root' })
export class SocketService {
  private socket?: PixelSocket;

  readonly connected = signal(false);
  readonly everConnected = signal(false);
  readonly status = signal<CanvasStatus>('ready');
  readonly online = signal<number | null>(null);

  readonly connect$ = new Subject<void>();
  readonly disconnect$ = new Subject<void>();
  readonly batch$ = new Subject<PixelBatchPayload>();
  readonly statusChange$ = new Subject<{ from: CanvasStatus; to: CanvasStatus }>();
  readonly chatMessage$ = new Subject<ChatMessagePayload>();
  readonly zoneLocked$ = new Subject<Zone>();
  readonly zoneReleased$ = new Subject<ZoneReleasedPayload>();

  connect(): void {
    if (this.socket) return;
    const socket: PixelSocket = io({ withCredentials: true });
    this.socket = socket;

    socket.on('connect', () => {
      this.connected.set(true);
      this.everConnected.set(true);
      this.connect$.next();
    });
    socket.on('disconnect', () => {
      this.connected.set(false);
      this.disconnect$.next();
    });
    socket.on('pixel:batch', (batch) => this.batch$.next(batch));
    socket.on('canvas:status', ({ status }) => {
      const from = this.status();
      this.status.set(status);
      this.statusChange$.next({ from, to: status });
    });
    socket.on('presence:count', ({ online }) => this.online.set(online));
    socket.on('chat:message', (message) => this.chatMessage$.next(message));
    socket.on('zone:locked', (zone) => this.zoneLocked$.next(zone));
    socket.on('zone:released', (payload) => this.zoneReleased$.next(payload));
  }

  reconnect(): void {
    this.socket?.disconnect();
    this.socket?.removeAllListeners();
    this.socket = undefined;
    this.connected.set(false);
    this.connect();
  }

  async placePixel(payload: PixelPlacePayload): Promise<PixelPlaceAck> {
    if (!this.socket?.connected) throw new Error('not-connected');
    return this.socket.timeout(ACK_TIMEOUT_MS).emitWithAck('pixel:place', payload);
  }

  async sendChat(text: string): Promise<ChatSendAck> {
    if (!this.socket?.connected) throw new Error('not-connected');
    return this.socket.timeout(ACK_TIMEOUT_MS).emitWithAck('chat:send', { text });
  }

  heartbeat(): void {
    if (this.socket?.connected) this.socket.emit('presence:heartbeat');
  }
}
