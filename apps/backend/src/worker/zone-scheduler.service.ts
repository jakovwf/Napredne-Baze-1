import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { RedisService } from '../redis/redis.service';
import { ZoneLocksService } from '../zone-locks/zone-locks.service';

const TICK_MS = 1_000;
const LOCK_PX = 5_000;

/**
 * oslobađa istekle zone, svake sekunde. radi pod lock-om lock:zone-scheduler, pa posao radi samo
 * jedna worker instanca. zona se oslobađa istom skriptom kao ručno otključavanje (unlock_zone.lua),
 * pa istek takođe ide u stream:events i klijentima kao zone:released.
 */
@Injectable()
export class ZoneSchedulerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger('ZoneScheduler');
  private timer?: NodeJS.Timeout;
  private current?: Promise<unknown>;

  constructor(
    private readonly redis: RedisService,
    private readonly lua: LuaScriptsService,
    private readonly zones: ZoneLocksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.appRole !== 'worker') return;
    this.timer = setInterval(() => {
      if (this.current) return; // prethodni tik još traje
      this.current = this.tick()
        .catch((e: Error) => this.logger.error(`tik nije uspeo: ${e.message}`))
        .finally(() => (this.current = undefined));
    }, TICK_MS);
    this.logger.log(`pokrenut (na ${TICK_MS} ms)`);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.current;
  }

  /** jedan prolaz; vraća broj oslobođenih zona (0 i kad lock drži druga instanca) */
  async tick(now = Date.now()): Promise<number> {
    const token = randomUUID();
    // lock: samo jedna instanca oslobađa zone (ističe sam ako instanca padne)
    const got = await this.redis.client.set(
      RedisKeys.lockZoneScheduler(),
      token,
      'PX',
      LOCK_PX,
      'NX',
    );
    if (got !== 'OK') return 0;

    try {
      let released = 0;
      for (const member of await this.zones.expiredMembers(now)) {
        const id = member.split('|')[0];
        const res = await this.zones.unlock(id, '', 'expired', now);
        if (res.ok) {
          released++;
        } else if (res.error === 'NOT_FOUND') {
          // hash je nestao (rezervni TTL), ostao je samo član ZSET-a
          await this.zones.removeMember(member);
          this.logger.warn(`zona ${id} bez detalja, uklonjena iz zones:active`);
        }
      }
      if (released > 0) this.logger.log(`isteklo zona: ${released}`);
      return released;
    } finally {
      // oslobađa lock samo ako ga još drži ova instanca
      await this.lua.run(
        'release_lock',
        [RedisKeys.lockZoneScheduler()],
        [token],
      );
    }
  }
}
