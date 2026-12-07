import { Inject, Injectable, Logger } from '@nestjs/common';
import { PALETTE } from '@pixelboard/shared';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { RedisKeys } from '../../redis/keys';
import { RedisService } from '../../redis/redis.service';
import { InvalidMoveError, Move, parseMove } from './move-record';
import { MoveWriter, Statement, counterStatements } from './move-writer';
import {
  RETRY_PAUSE_MS,
  StreamPersister,
  sleep,
  type StreamEntry,
} from './stream-persister';

export { PERSISTER_GROUP, type StreamEntry } from './stream-persister';

/**
 * prebacuje poteze iz Redis Stream-a (stream:moves) u Cassandru.
 * poruka se potvrđuje (XACK) tek posle uspešnog upisa, pa pad u bilo kom trenutku pre toga
 * ostavlja poruku pending i ona se ponovo obrađuje. činjenice su idempotentne (ključ iz ID-a
 * poruke), a brojači nisu (aproksimacija).
 */
@Injectable()
export class PersisterService extends StreamPersister {
  protected readonly logger = new Logger('Persister');
  protected readonly stream = RedisKeys.streamMoves();
  private readonly limits: { width: number; height: number; colors: number };

  constructor(
    redis: RedisService,
    private readonly writer: MoveWriter,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    super(redis, config);
    this.limits = {
      width: config.canvas.width,
      height: config.canvas.height,
      colors: PALETTE.length,
    };
  }

  protected async persist(entries: StreamEntry[]): Promise<boolean> {
    const moves: Move[] = [];
    for (const [id, fields] of entries) {
      try {
        moves.push(parseMove(id, fields, this.limits));
      } catch (err) {
        if (!(err instanceof InvalidMoveError)) throw err;
        // neispravna poruka se loguje i potvrđuje, da ne blokira ostale
        this.logger.warn(`odbačena poruka ${id}: ${err.message}`);
      }
    }
    if (moves.length === 0) return true;

    // prvo činjenice (idempotentne), pa brojači; greška znači ponavljanje posle kratke pauze
    let factsDone = false;
    let counters: Statement[] | null = null;
    for (let attempt = 1; ; attempt++) {
      try {
        if (!factsDone) {
          await this.writer.writeFacts(moves);
          factsDone = true;
        }
        counters ??= counterStatements(moves);
        counters = await this.writer.applyCounters(counters);
        if (counters.length > 0) {
          throw new Error(`${counters.length} brojača nije upisano`);
        }
        return true;
      } catch (err) {
        this.logger.error(
          `batch od ${moves.length} poteza nije upisan (pokušaj ${attempt}): ${(err as Error).message}`,
        );
        if (this.stopping) return false; // ostaje pending, preuzima ga sledeći start
        await sleep(RETRY_PAUSE_MS);
      }
    }
  }
}
