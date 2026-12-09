import { Logger } from '@nestjs/common';
import {
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { PixelsPurchasedPayload } from '@pixelboard/shared';
import type { CanvasServer } from '../canvas/canvas.gateway';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

/**
 * market:purchased klijentima. kupovinu objavljuje buy_pixels.lua na kanalu market:updates,
 * pa vest stiže svim api instancama, bez obzira na koju je stigla kupovina.
 */
@WebSocketGateway()
export class MarketGateway implements OnGatewayInit {
  private readonly logger = new Logger('MarketGateway');

  @WebSocketServer() server!: CanvasServer;

  constructor(private readonly redis: RedisService) {}

  async afterInit(): Promise<void> {
    // poseban subscriber: konekcija u subscribe režimu ne sme da izvršava obične komande
    const sub = this.redis.duplicate('market-sub', {
      maxRetriesPerRequest: null,
    });
    sub.on('message', (_channel: string, message: string) =>
      this.onUpdate(message),
    );
    await sub.subscribe(RedisKeys.marketUpdates());
  }

  onUpdate(message: string): void {
    let payload: PixelsPurchasedPayload;
    try {
      payload = JSON.parse(message) as PixelsPurchasedPayload;
    } catch {
      this.logger.warn(`neispravna poruka: ${message}`);
      return;
    }
    // local: svaka instanca ima svoju pretplatu, pa bi emit kroz adapter stigao dvaput
    this.server.local.emit('market:purchased', payload);
  }
}
