import { Inject, Injectable, Logger } from '@nestjs/common';
import { CassandraService } from '../../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { RedisKeys } from '../../redis/keys';
import { RedisService } from '../../redis/redis.service';
import { executeAll } from './move-writer';
import {
  RETRY_PAUSE_MS,
  StreamPersister,
  sleep,
  type StreamEntry,
} from './stream-persister';
import {
  InvalidEventError,
  parseZoneEvent,
  zoneEventStatements,
  type ZoneEvent,
} from './zone-event';

@Injectable()
export class EventsPersisterService extends StreamPersister {
  protected readonly logger = new Logger('EventsPersister');
  protected readonly stream = RedisKeys.streamEvents();

  constructor(
    redis: RedisService,
    private readonly db: CassandraService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    super(redis, config);
  }

  protected async persist(entries: StreamEntry[]): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      const events: { id: string; event: ZoneEvent }[] = [];
      for (const [id, fields] of entries) {
        try {
          events.push({ id, event: parseZoneEvent(fields) });
        } catch (err) {
          if (!(err instanceof InvalidEventError)) throw err;
          if (attempt === 1)
            this.logger.warn(`odbačen događaj ${id}: ${err.message}`);
        }
      }
      const released = new Set(
        events
          .filter(({ event }) => event.type === 'zone_released')
          .map(({ event }) => event.zoneId),
      );
      const now = Date.now();
      const statements = events.flatMap(({ id, event }) =>
        zoneEventStatements(event, id, now, released.has(event.zoneId)),
      );
      const failed = await executeAll(this.db.client, statements);
      if (failed.length === 0) return true;
      this.logger.error(
        `${failed.length} od ${statements.length} upisa nije uspelo (pokušaj ${attempt}): ${failed[0].error.message}`,
      );
      if (this.stopping) return false;
      await sleep(RETRY_PAUSE_MS);
    }
  }
}
