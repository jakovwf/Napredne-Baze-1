import { Injectable, Logger } from '@nestjs/common';
import { CassandraService } from '../cassandra/cassandra.service';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

const WALLET_SCOPE = 'main';
const PAGE_SIZE = 5000;

@Injectable()
export class MarketStateService {
  private readonly logger = new Logger('MarketState');

  constructor(
    private readonly redis: RedisService,
    private readonly db: CassandraService,
  ) {}

  async isLoaded(): Promise<boolean> {
    return (await this.redis.client.exists(RedisKeys.marketLoaded())) === 1;
  }

  async ensureLoaded(): Promise<void> {
    if (await this.isLoaded()) return;

    const wallets: Record<string, number> = {};
    for await (const r of this.rows(
      'SELECT user_id, balance FROM wallets WHERE scope = ?',
      [WALLET_SCOPE],
    )) {
      wallets[String(r['user_id'])] = Number(r['balance']);
    }

    const multi = this.redis.client.multi();
    if (Object.keys(wallets).length > 0) {
      multi.hset(RedisKeys.walletBalances(), wallets);
    }
    multi.set(RedisKeys.marketLoaded(), '1');
    await multi.exec();

    this.logger.log(
      `učitano iz Cassandre: stanja kredita ${Object.keys(wallets).length}`,
    );
  }

  private async *rows(query: string, params: unknown[]) {
    let pageState: string | undefined;
    do {
      const res = await this.db.client.execute(query, params, {
        prepare: true,
        fetchSize: PAGE_SIZE,
        pageState,
      });
      yield* res.rows;
      pageState = res.pageState ?? undefined;
    } while (pageState);
  }
}
