import { Injectable } from '@nestjs/common';
import { PRESENCE_WINDOW_MS } from '@pixelboard/shared';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

/**
 * online status u ZSET-u online:users: member = userId, score = vreme poslednjeg heartbeat-a.
 * korisnik je online ako mu je score u poslednjih PRESENCE_WINDOW_MS.
 */
@Injectable()
export class PresenceService {
  constructor(private readonly redis: RedisService) {}

  /** ZADD postavlja novi score i za korisnika koji je već u skupu */
  async heartbeat(uid: string, now = Date.now()): Promise<void> {
    // vreme poslednjeg javljanja korisnika
    await this.redis.client.zadd(RedisKeys.onlineUsers(), now, uid);
  }

  /** broj korisnika sa heartbeat-om unutar prozora */
  count(now = Date.now()): Promise<number> {
    // broji članove sa score-om >= now - prozor
    return this.redis.client.zcount(
      RedisKeys.onlineUsers(),
      now - PRESENCE_WINDOW_MS,
      '+inf',
    );
  }

  /** briše korisnike van prozora (isti prozor kao count); vraća broj obrisanih */
  cleanup(now = Date.now()): Promise<number> {
    // "(" znači strogo manje, pa se briše tačno ono što count ne broji
    return this.redis.client.zremrangebyscore(
      RedisKeys.onlineUsers(),
      '-inf',
      `(${now - PRESENCE_WINDOW_MS}`,
    );
  }
}
