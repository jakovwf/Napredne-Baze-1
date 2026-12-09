import { Injectable, Logger } from '@nestjs/common';
import { HEATMAP_GRID } from '@pixelboard/shared';
import { CassandraService } from '../cassandra/cassandra.service';
import { RedisKeys } from '../redis/keys';
import { RedisService } from '../redis/redis.service';
import { ownerField, ownerValue } from './ownership';

const WALLET_SCOPE = 'main';
const PAGE_SIZE = 5000;

/**
 * krediti, heat po ćelijama i kupljeni pikseli iz Cassandre nazad u Redis: posle gubitka Redisa
 * i pri prvom pokretanju sa marketplace-om (potezi od ranije postoje samo u Cassandri).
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
  async ensureLoaded(now = Date.now()): Promise<void> {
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

    // kupljeni pikseli koji još traju (istekli redovi su već nestali sa TTL-om)
    const owned: {
      field: string;
      value: string;
      uid: string;
      expiresAt: number;
      purchasedAt: number;
    }[] = [];
    for await (const r of this.rows(
      'SELECT x, y, owner_id, owner_name, purchased_at, expires_at FROM pixel_ownership_active WHERE scope = ?',
      [WALLET_SCOPE],
    )) {
      const expiresAt = (r['expires_at'] as Date).getTime();
      if (expiresAt <= now) continue;
      const uid = String(r['owner_id']);
      owned.push({
        field: ownerField(r['x'] as number, r['y'] as number),
        value: ownerValue(
          uid,
          expiresAt,
          (r['owner_name'] as string | null) ?? '',
        ),
        uid,
        expiresAt,
        purchasedAt: (r['purchased_at'] as Date).getTime(),
      });
    }

    // oglasi: važi samo oglas čiji je autor i dalje vlasnik i koji je mlađi od vlasništva
    // (kupovina ne briše red u Cassandri, a u Redisu je oglas tada već bio obrisan)
    const ownerOf = new Map(owned.map((o) => [o.field, o]));
    const listings: Record<string, number> = {};
    for await (const r of this.rows(
      'SELECT x, y, seller_id, price, listed_at FROM pixel_listings_active WHERE scope = ?',
      [WALLET_SCOPE],
    )) {
      const field = ownerField(r['x'] as number, r['y'] as number);
      const owner = ownerOf.get(field);
      if (
        owner &&
        owner.uid === String(r['seller_id']) &&
        (r['listed_at'] as Date).getTime() >= owner.purchasedAt
      ) {
        listings[field] = Number(r['price']);
      }
    }

    // sve ili ništa: oznaka "učitano" ide u istoj transakciji kao i podaci
    const multi = this.redis.client.multi();
    if (Object.keys(wallets).length > 0) {
      multi.hset(RedisKeys.walletBalances(), wallets);
    }
    if (Object.keys(heat).length > 0) {
      multi.hset(RedisKeys.heatCells(), heat);
    }
    for (const o of owned) {
      // isto što radi buy_pixels.lua: vrednost, istek polja i spisak piksela korisnika;
      // HSET skida istek polja, zato HPEXPIREAT ide posle njega
      multi
        .hset(RedisKeys.pixelOwners(), o.field, o.value)
        .call(
          'HPEXPIREAT',
          RedisKeys.pixelOwners(),
          o.expiresAt,
          'FIELDS',
          1,
          o.field,
        )
        .zadd(RedisKeys.userPixels(o.uid), o.expiresAt, o.field);
    }
    for (const [field, price] of Object.entries(listings)) {
      multi.zadd(RedisKeys.marketListings(), price, field);
    }
    multi.set(RedisKeys.marketLoaded(), '1');
    const results = (await multi.exec()) ?? [];
    // pojedinačna komanda u MULTI-ju može da padne a da exec ipak uspe (npr. Redis stariji od
    // 7.4 ne zna HPEXPIREAT): tada se oznaka briše, da se učitavanje ponovi, a ne da pikseli
    // ostanu bez isteka
    const failed = results.find(([err]) => err);
    if (failed) {
      await this.redis.client.del(RedisKeys.marketLoaded());
      throw new Error(`učitavanje piksela nije uspelo: ${failed[0]?.message}`);
    }

    this.logger.log(
      `učitano iz Cassandre: stanja kredita ${Object.keys(wallets).length}, heat ćelija ${Object.keys(heat).length}, kupljenih piksela ${owned.length}, oglasa ${Object.keys(listings).length}`,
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
