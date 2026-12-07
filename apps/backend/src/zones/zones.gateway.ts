import { Logger } from '@nestjs/common';
import {
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Zone, ZoneReleasedPayload } from '@pixelboard/shared';
import type { CanvasServer } from '../canvas/canvas.gateway';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

/** poruka na kanalu zones:updates (pišu je lock_zone.lua i unlock_zone.lua) */
export type ZoneUpdate =
  { type: 'locked'; zone: Zone } | ({ type: 'released' } & ZoneReleasedPayload);

/**
 * zone:locked i zone:released klijentima. promene stižu preko Pub/Sub kanala zones:updates,
 * pa isti put radi i za zaključavanje sa bilo koje api instance i za istek iz worker-a.
 */
@WebSocketGateway()
export class ZonesGateway implements OnGatewayInit {
  private readonly logger = new Logger('ZonesGateway');

  @WebSocketServer() server!: CanvasServer;

  constructor(private readonly redis: RedisService) {}

  async afterInit(): Promise<void> {
    // poseban subscriber: konekcija u subscribe režimu ne sme da izvršava obične komande
    const sub = this.redis.duplicate('zones-sub', {
      maxRetriesPerRequest: null,
    });
    sub.on('message', (_channel: string, message: string) =>
      this.onUpdate(message),
    );
    // pretplata na promene zona
    await sub.subscribe(RedisKeys.zonesUpdates());
  }

  onUpdate(message: string): void {
    let update: ZoneUpdate;
    try {
      update = JSON.parse(message) as ZoneUpdate;
    } catch {
      this.logger.warn(`neispravna poruka: ${message}`);
      return;
    }
    // local: svaka instanca ima svoju pretplatu, pa bi emit kroz adapter stigao dvaput
    if (update.type === 'locked') {
      this.server.local.emit('zone:locked', update.zone);
    } else if (update.type === 'released') {
      this.server.local.emit('zone:released', {
        id: update.id,
        reason: update.reason,
      });
    }
  }
}
