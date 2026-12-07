import { PRESENCE_WINDOW_MS } from '@pixelboard/shared';
import type { RedisService } from '../redis/redis.service';
import { PresenceService } from './presence.service';

describe('PresenceService', () => {
  const client = {
    zadd: jest.fn().mockResolvedValue(1),
    zcount: jest.fn().mockResolvedValue(3),
    zremrangebyscore: jest.fn().mockResolvedValue(2),
  };
  const service = new PresenceService({ client } as unknown as RedisService);
  const now = 1_000_000;

  beforeEach(() => jest.clearAllMocks());

  it('heartbeat upisuje userId sa trenutnim vremenom kao score', async () => {
    await service.heartbeat('u1', now);
    expect(client.zadd).toHaveBeenCalledWith('online:users', now, 'u1');
  });

  it('count broji samo prozor [now - PRESENCE_WINDOW_MS, +inf]', async () => {
    expect(await service.count(now)).toBe(3);
    expect(client.zcount).toHaveBeenCalledWith(
      'online:users',
      now - PRESENCE_WINDOW_MS,
      '+inf',
    );
  });

  it('cleanup briše strogo starije od prozora (isti prag kao count)', async () => {
    expect(await service.cleanup(now)).toBe(2);
    expect(client.zremrangebyscore).toHaveBeenCalledWith(
      'online:users',
      '-inf',
      `(${now - PRESENCE_WINDOW_MS}`,
    );
  });
});
