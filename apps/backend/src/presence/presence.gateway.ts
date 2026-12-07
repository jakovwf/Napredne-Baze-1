import { Logger, OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { CanvasServer, CanvasSocket } from '../canvas/canvas.gateway';
import { PresenceService } from './presence.service';

/** koliko često se čisti ZSET i šalje broj online korisnika (samo ako se promenio) */
export const PRESENCE_BROADCAST_MS = 3_000;

/**
 * online status. korisnika u socket.data postavlja middleware iz CanvasGateway-a
 * (svi gateway-i dele isti Socket.IO server).
 *
 * disconnect se ne obrađuje: korisnik nestaje sam kad mu heartbeat izađe iz prozora.
 * tako nema provere drugih tabova i drugih api instanci.
 */
@WebSocketGateway()
export class PresenceGateway
  implements OnGatewayInit, OnGatewayConnection, OnModuleDestroy
{
  private readonly logger = new Logger('Presence');
  private timer?: NodeJS.Timeout;
  private lastSent: number | null = null;

  @WebSocketServer() server!: CanvasServer;

  constructor(private readonly presence: PresenceService) {}

  afterInit(): void {
    this.timer = setInterval(() => void this.tick(), PRESENCE_BROADCAST_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** nov klijent (i gost) odmah dobija trenutni broj */
  async handleConnection(socket: CanvasSocket): Promise<void> {
    try {
      socket.emit('presence:count', { online: await this.presence.count() });
    } catch (err) {
      this.logger.warn(`broj online nije poslat: ${(err as Error).message}`);
    }
  }

  /** gost se ne broji */
  @SubscribeMessage('presence:heartbeat')
  async onHeartbeat(@ConnectedSocket() socket: CanvasSocket): Promise<void> {
    const user = socket.data.user;
    if (!user) return;
    await this.presence.heartbeat(user.id);
  }

  /** čišćenje starih i slanje broja, samo kad se promenio */
  async tick(): Promise<void> {
    try {
      await this.presence.cleanup();
      const online = await this.presence.count();
      if (online === this.lastSent) return;
      this.lastSent = online;
      // local: svaka instanca šalje svojim socketima (sve čitaju isti ZSET),
      // pa poruka ne stiže dvaput kroz adapter
      this.server.local.emit('presence:count', { online });
    } catch (err) {
      this.logger.warn(`presence tick nije uspeo: ${(err as Error).message}`);
    }
  }
}
