import { Logger } from '@nestjs/common';
import {
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type {
  PixelsListedPayload,
  PixelsPurchasedPayload,
} from '@pixelboard/shared';
import type { CanvasServer } from '../canvas/canvas.gateway';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

/** poruka na kanalu market:updates (pišu je buy_pixels.lua i list_pixels.lua) */
export type MarketUpdate =
  | ({ type: 'purchased' } & PixelsPurchasedPayload)
  | ({ type: 'listed' } & PixelsListedPayload);

function withoutType<T extends { type: string }>(update: T): Omit<T, 'type'> {
  const copy = { ...update } as Partial<T>;
  delete copy.type;
  return copy as Omit<T, 'type'>;
}

/**
 * market:purchased i market:listed klijentima. kupovinu objavljuje buy_pixels.lua, a oglase
 * list_pixels.lua, na kanalu market:updates, pa vest stiže svim api instancama, bez obzira na
 * koju je stigao zahtev.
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
    let update: MarketUpdate;
    try {
      update = JSON.parse(message) as MarketUpdate;
    } catch {
      this.logger.warn(`neispravna poruka: ${message}`);
      return;
    }
    // local: svaka instanca ima svoju pretplatu, pa bi emit kroz adapter stigao dvaput
    // tip poruke služi samo za usmeravanje, klijentu se ne šalje
    if (update.type === 'purchased') {
      this.server.local.emit('market:purchased', withoutType(update));
    } else if (update.type === 'listed') {
      this.server.local.emit('market:listed', withoutType(update));
    }
  }
}
