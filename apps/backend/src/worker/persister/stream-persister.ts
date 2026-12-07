import {
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { hostname } from 'node:os';
import type { AppConfig } from '../../config/config';
import type { RedisService } from '../../redis/redis.service';
import {
  parsePendingSummary,
  parseXinfoGroups,
  safeTrimId,
} from './stream-info';

/** ista consumer grupa za oba streama (grupe su po streamu, pa se ne mešaju) */
export const PERSISTER_GROUP = 'persisters';

/** [id, [polje, vrednost, ...]] */
export type StreamEntry = [string, string[]];

const CLAIM_INTERVAL_MS = 30_000;
const TRIM_INTERVAL_MS = 10_000;
export const RETRY_PAUSE_MS = 1_000;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * zajednički obrazac za prebacivanje Redis Stream-a u Cassandru (stream:moves, stream:events):
 * consumer grupa, XREADGROUP u petlji, XACK tek posle uspešnog upisa, XAUTOCLAIM poruka
 * consumer-a koji je pao i XTRIM MINID do najstarije nepotvrđene poruke.
 * podklasa zadaje stream i upis (`persist`).
 */
export abstract class StreamPersister
  implements OnApplicationBootstrap, OnModuleDestroy
{
  protected abstract readonly logger: Logger;
  /** ključ streama */
  protected abstract readonly stream: string;

  /**
   * upisuje batch u Cassandru, uz ponavljanje dok ne uspe. vraća false ako je rad zaustavljen
   * pre uspeha: tada se poruke ne potvrđuju (ostaju pending, preuzima ih sledeći start).
   */
  protected abstract persist(entries: StreamEntry[]): Promise<boolean>;

  consumer = `worker-${hostname()}-${process.pid}`;

  protected stopping = false;
  private blocking?: Redis;
  private loop?: Promise<void>;
  private claimTimer?: NodeJS.Timeout;
  private lastTrim = 0;
  /** obrada je serijalizovana: glavna petlja i XAUTOCLAIM se ne preklapaju */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    protected readonly redis: RedisService,
    protected readonly config: AppConfig,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.appRole === 'worker') await this.start();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.loop) await this.stop();
  }

  async start(): Promise<void> {
    this.stopping = false;
    await this.ensureGroup();
    // posebna konekcija: XREADGROUP BLOCK zaključava konekciju dok čeka poruke
    this.blocking = this.redis.duplicate(`persister-read:${this.stream}`, {
      maxRetriesPerRequest: null,
    });
    this.loop = this.runLoop();
    this.claimTimer = setInterval(() => {
      this.claimOnce().catch((e: Error) =>
        this.logger.warn(`preuzimanje nije uspelo: ${e.message}`),
      );
    }, CLAIM_INTERVAL_MS);
    this.logger.log(`pokrenut kao ${this.consumer} (${this.stream})`);
  }

  /** tekući batch se dovrši (upis i potvrda), pa se konekcija zatvori */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.claimTimer) clearInterval(this.claimTimer);
    await this.loop; // petlja izlazi najkasnije posle jednog BLOCK intervala
    await this.chain;
    this.blocking?.disconnect();
    this.blocking = undefined;
    this.loop = undefined;
  }

  /**
   * grupa se pravi od ID-a 0 (ne $), da poruke dodate pre kreiranja grupe ne propadnu;
   * MKSTREAM pravi stream ako ne postoji, a BUSYGROUP znači da grupa već postoji
   */
  async ensureGroup(): Promise<void> {
    try {
      // pravi consumer grupu nad streamom
      await this.redis.client.xgroup(
        'CREATE',
        this.stream,
        PERSISTER_GROUP,
        '0',
        'MKSTREAM',
      );
    } catch (err) {
      if (!(err as Error).message.includes('BUSYGROUP')) throw err;
    }
  }

  private async runLoop(): Promise<void> {
    while (!this.stopping) {
      try {
        // čita nove poruke za ovog consumer-a (samo ">" = još neisporučene)
        const res = (await this.blocking!.call(
          'XREADGROUP',
          'GROUP',
          PERSISTER_GROUP,
          this.consumer,
          'COUNT',
          this.config.persister.batchSize,
          'BLOCK',
          this.config.persister.blockMs,
          'STREAMS',
          this.stream,
          '>',
        )) as [string, StreamEntry[]][] | null;
        if (res?.[0]?.[1]?.length) await this.processEntries(res[0][1]);
      } catch (err) {
        if (this.stopping) break;
        const msg = (err as Error).message;
        // Redis je obrisan pa su nestali i stream i grupa: to je očekivano posle pada,
        // pa samo upozorenje, nova grupa i odmah nastavak čitanja
        if (msg.includes('NOGROUP')) {
          this.logger.warn(
            `nema consumer grupe za ${this.stream} (Redis obrisan), pravim je ponovo`,
          );
          try {
            await this.ensureGroup();
            continue;
          } catch (e) {
            this.logger.error(
              `pravljenje grupe nije uspelo: ${(e as Error).message}`,
            );
          }
        } else {
          this.logger.error(`greška u petlji: ${msg}`);
        }
        await sleep(RETRY_PAUSE_MS);
      }
    }
  }

  /** obrada jednog batch-a, serijalizovano */
  processEntries(entries: StreamEntry[]): Promise<void> {
    const run = this.chain.then(() => this.processBatch(entries));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async processBatch(entries: StreamEntry[]): Promise<void> {
    if (!(await this.persist(entries))) return;
    await this.ack(entries.map(([id]) => id));
    await this.trimIfDue();
  }

  /** XACK uz ponavljanje: bez potvrde poruka bi se ponovo obrađivala */
  private async ack(ids: string[]): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        // potvrđuje obrađene poruke, pa više nisu pending
        await this.redis.client.xack(this.stream, PERSISTER_GROUP, ...ids);
        return;
      } catch (err) {
        this.logger.error(`XACK nije uspeo: ${(err as Error).message}`);
        if (this.stopping && attempt >= 3) throw err;
        await sleep(RETRY_PAUSE_MS);
      }
    }
  }

  /**
   * preuzima poruke consumer-a koji je pao (pending duže od PERSISTER_CLAIM_IDLE_MS) i obrađuje
   * ih istom putanjom kao nove; vraća broj preuzetih poruka
   */
  async claimOnce(): Promise<number> {
    let cursor = '0-0';
    let total = 0;
    do {
      let res: [string, (StreamEntry | null)[], string[]?];
      try {
        // XAUTOCLAIM: dodeljuje ovom consumer-u poruke koje predugo stoje nepotvrđene
        res = (await this.redis.client.call(
          'XAUTOCLAIM',
          this.stream,
          PERSISTER_GROUP,
          this.consumer,
          this.config.persister.claimIdleMs,
          cursor,
          'COUNT',
          this.config.persister.batchSize,
        )) as [string, (StreamEntry | null)[], string[]?];
      } catch (err) {
        if (!(err as Error).message.includes('NOGROUP')) throw err;
        await this.ensureGroup();
        return total;
      }
      cursor = res[0];
      const entries = res[1].filter((e): e is StreamEntry => !!e);
      if (entries.length > 0) {
        this.logger.warn(`preuzeto ${entries.length} nepotvrđenih poruka`);
        await this.processEntries(entries);
        total += entries.length;
      }
    } while (cursor !== '0-0' && !this.stopping);
    return total;
  }

  private async trimIfDue(): Promise<void> {
    if (Date.now() - this.lastTrim < TRIM_INTERVAL_MS) return;
    this.lastTrim = Date.now();
    try {
      await this.trim();
    } catch (err) {
      this.logger.warn(`trimovanje nije uspelo: ${(err as Error).message}`);
    }
  }

  /**
   * XTRIM MINID do najstarijeg pending ID-a (ili last-delivered-id ako nema pending poruka).
   * nikad MAXLEN: briše najstarije poruke bez obzira da li su upisane u Cassandru.
   * `exact` (bez `~`) koriste testovi, a rad koristi približno trimovanje (jeftinije).
   */
  async trim(exact = false): Promise<number> {
    // sažetak nepotvrđenih poruka grupe (broj i najstariji ID)
    const pending = parsePendingSummary(
      await this.redis.client.call('XPENDING', this.stream, PERSISTER_GROUP),
    );
    // last-delivered-id grupe
    const groups = parseXinfoGroups(
      await this.redis.client.call('XINFO', 'GROUPS', this.stream),
    );
    const minId = safeTrimId(
      pending,
      groups.find((g) => g.name === PERSISTER_GROUP),
    );
    if (!minId) return 0;
    // briše poruke starije od bezbednog ID-a
    return Number(
      await this.redis.client.call(
        'XTRIM',
        this.stream,
        'MINID',
        ...(exact ? [] : ['~']),
        minId,
      ),
    );
  }
}
