import { Injectable, Logger } from '@nestjs/common';
import { HEATMAP_GRID } from '@pixelboard/shared';
import { CassandraService } from '../cassandra/cassandra.service';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';

const WALLET_SCOPE = 'main';
const PAGE_SIZE = 5000;

/**
 * krediti i heat po ćelijama iz Cassandre nazad u Redis: posle gubitka Redisa i pri prvom
 * pokretanju sa marketplace-om (potezi od ranije postoje samo u Cassandri).
 * poziva ga RecoveryService pod lock-om `lock:recovery`.
 */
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

  /** ne radi ništa ako je već učitano */
  async ensureLoaded(): Promise<void> {
    if (await this.isLoaded()) return;

    const wallets: Record<string, number> = {};
    // sva stanja kredita (jedna particija)
    for await (const r of this.rows(
      'SELECT user_id, balance FROM wallets WHERE scope = ?',
      [WALLET_SCOPE],
    )) {
      wallets[String(r['user_id'])] = Number(r['balance']);
    }

    const heat: Record<string, string> = {};
    // brojači poteza po ćelijama (jedna particija po mreži)
    for await (const r of this.rows(
      'SELECT cell_x, cell_y, moves FROM heatmap_total WHERE grid = ?',
      [HEATMAP_GRID],
    )) {
      heat[`${r['cell_x']}:${r['cell_y']}`] = String(r['moves']);
    }

    // sve ili ništa: oznaka "učitano" ide u istoj transakciji kao i podaci
    const multi = this.redis.client.multi();
    if (Object.keys(wallets).length > 0) {
      multi.hset(RedisKeys.walletBalances(), wallets);
    }
    if (Object.keys(heat).length > 0) {
      multi.hset(RedisKeys.heatCells(), heat);
    }
    multi.set(RedisKeys.marketLoaded(), '1');
    await multi.exec();

    this.logger.log(
      `učitano iz Cassandre: stanja kredita ${Object.keys(wallets).length}, heat ćelija ${Object.keys(heat).length}`,
    );
  }

  /** svi redovi upita, stranicu po stranicu */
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
