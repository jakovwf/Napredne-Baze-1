import { Inject, Injectable, Logger } from '@nestjs/common';
import { CassandraService } from '../../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { RedisKeys } from '../../redis/keys';
import { RedisService } from '../../redis/redis.service';
import {
  LISTED_EVENT,
  PURCHASE_EVENT,
  SALES_EVENT,
  fieldOf,
  listedStatements,
  parseListedEvent,
  parsePurchaseEvent,
  parseSalesEvent,
  purchaseStatements,
  salesStatements,
} from './market-event';
import { executeAll, type Statement } from './move-writer';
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

/**
 * prebacuje događaje iz stream:events u Cassandru, istim obrascem kao potezi:
 * - zone (zone_locks_by_month, zone_locks_by_owner, zone_locks_active),
 * - kupovine, prodaje i oglasi piksela (credit_ledger_by_user, wallets, pixel_ownership_active,
 *   pixel_listings_active).
 * svi upisi su idempotentni (bez brojača), pa se ceo batch ponavlja dok ne uspe.
 */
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
      const events: ZoneEvent[] = [];
      // događaji tržišta: upiti se prave pri svakom pokušaju (TTL vlasništva je preostalo vreme)
      const market: ((now: number) => Statement[])[] = [];
      for (const [id, fields] of entries) {
        try {
          const type = fieldOf(fields, 'type');
          if (type === PURCHASE_EVENT) {
            const event = parsePurchaseEvent(fields);
            market.push((now) => purchaseStatements(event, id, now));
          } else if (type === SALES_EVENT) {
            const event = parseSalesEvent(fields);
            market.push(() => salesStatements(event, id));
          } else if (type === LISTED_EVENT) {
            const event = parseListedEvent(fields);
            market.push(() => listedStatements(event, id));
          } else {
            events.push(parseZoneEvent(fields));
          }
        } catch (err) {
          if (!(err instanceof InvalidEventError)) throw err;
          // neispravna poruka se loguje i potvrđuje, da ne blokira ostale
          if (attempt === 1)
            this.logger.warn(`odbačen događaj ${id}: ${err.message}`);
        }
      }
      // upisi u batch-u idu konkurentno, pa INSERT u aktivne ne sme da se trka sa DELETE-om
      // iste zone: zona koja se u ovom batch-u i oslobađa se ne upisuje u aktivne
      const released = new Set(
        events.filter((e) => e.type === 'zone_released').map((e) => e.zoneId),
      );
      // upiti se prave pri svakom pokušaju: TTL aktivne zone je preostalo vreme
      const now = Date.now();
      const statements: Statement[] = [
        ...events.flatMap((e) =>
          zoneEventStatements(e, now, released.has(e.zoneId)),
        ),
        // ID poruke daje vreme u redisu, od kog zavisi redosled upisa kredita
        ...market.flatMap((build) => build(now)),
      ];
      const failed = await executeAll(this.db.client, statements);
      if (failed.length === 0) return true;
      this.logger.error(
        `${failed.length} od ${statements.length} upisa nije uspelo (pokušaj ${attempt}): ${failed[0].error.message}`,
      );
      if (this.stopping) return false; // ostaje pending, preuzima ga sledeći start
      await sleep(RETRY_PAUSE_MS);
    }
  }
}
