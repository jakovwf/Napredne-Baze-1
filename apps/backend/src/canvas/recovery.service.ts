import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { CanvasStatus } from '@pixelboard/shared';
import { randomUUID } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { WalletStateService } from '../wallet/wallet-state.service';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';
import { RedisService } from '../redis/redis.service';
import {
  MovesReaderService,
  cursorAfterSnapshot,
} from '../snapshot/moves-reader.service';
import { SnapshotMeta, SnapshotsService } from '../snapshot/snapshots.service';
import { ZoneLocksService } from '../zone-locks/zone-locks.service';
import { CanvasGateway } from './canvas.gateway';

const LOCK_PX = 600_000;
const CHECK_EVERY_MS = 5_000;

@Injectable()
export class RecoveryService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger('Recovery');
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  recoveries = 0;

  constructor(
    private readonly redis: RedisService,
    private readonly lua: LuaScriptsService,
    private readonly gateway: CanvasGateway,
    private readonly snapshots: SnapshotsService,
    private readonly moves: MovesReaderService,
    private readonly zones: ZoneLocksService,
    private readonly wallet: WalletStateService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    void this.check();
    this.timer = setInterval(() => void this.check(), CHECK_EVERY_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  check(): Promise<void> {
    this.running ??= this.ensureReady()
      .catch((err: Error) =>
        this.logger.error(`oporavak nije uspeo: ${err.message}`),
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  async settled(): Promise<void> {
    await this.running;
  }

  async ensureReady(): Promise<void> {
    if ((await this.isReady()) && (await this.wallet.isLoaded())) return;

    const token = randomUUID();
    const got = await this.redis.client.set(
      RedisKeys.lockRecovery(),
      token,
      'PX',
      LOCK_PX,
      'NX',
    );
    if (got !== 'OK') return;

    try {
      if (await this.isReady()) {
        await this.wallet.ensureLoaded();
        return;
      }
      await this.rebuild();
    } finally {
      await this.lua
        .run('release_lock', [RedisKeys.lockRecovery()], [token])
        .catch(() => undefined);
    }
  }

  private async isReady(): Promise<boolean> {
    const [status, exists] = await Promise.all([
      this.redis.client.get(RedisKeys.canvasStatus()),
      this.redis.client.exists(RedisKeys.canvasMain()),
    ]);
    return status === 'ready' && exists === 1;
  }

  private async rebuild(): Promise<void> {
    const started = Date.now();
    const { width, height, cooldownMs } = this.config.canvas;
    await this.setStatus('recovering');

    const { data, version, source } = await this.restore();

    await this.redis.client
      .multi()
      .set(RedisKeys.canvasMain(), data)
      .set(RedisKeys.canvasVersion(), String(version))
      .hset(RedisKeys.configCanvas(), {
        width,
        height,
        cooldown_ms: cooldownMs,
      })
      .exec();
    const zones = await this.zones.restoreActive();
    await this.wallet.ensureLoaded();
    await this.setStatus('ready');

    this.recoveries++;
    this.logger.log(
      `platno spremno (${width}x${height}, verzija ${version}, ${source}, zona: ${zones}) za ${Date.now() - started} ms`,
    );
  }

  private async restore(): Promise<{
    data: Buffer;
    version: number;
    source: string;
  }> {
    const { width, height } = this.config.canvas;

    for (const meta of await this.snapshots.list()) {
      if (meta.width !== width || meta.height !== height) {
        this.logger.warn(
          `preskačem snapshot ${meta.width}x${meta.height}, konfiguracija je ${width}x${height}`,
        );
        continue;
      }
      const data = await this.snapshots.loadData(meta);
      if (!data) {
        this.logger.warn(
          `preskačem neupotrebljiv snapshot v${meta.canvasVersion}`,
        );
        continue;
      }
      const applied = await this.replay(data, meta);
      return {
        data,
        version: meta.canvasVersion + applied,
        source: `snapshot v${meta.canvasVersion} + ${applied} poteza iz replay-a`,
      };
    }

    const data = Buffer.alloc(width * height);
    const meta = await this.snapshots.save({
      data,
      version: 0,
      lastStreamId: '0-0',
      width,
      height,
    });
    const applied = await this.replay(data, meta);
    return {
      data,
      version: applied,
      source: `prazno platno + snapshot #0 + ${applied} poteza iz replay-a`,
    };
  }

  private async replay(data: Buffer, meta: SnapshotMeta): Promise<number> {
    const { width, height } = this.config.canvas;
    let applied = 0;
    for await (const page of this.moves.read(cursorAfterSnapshot(meta))) {
      for (const m of page) {
        if (m.x < 0 || m.y < 0 || m.x >= width || m.y >= height) continue;
        data[m.y * width + m.x] = m.color;
        applied++;
      }
    }
    return applied;
  }

  private async setStatus(status: CanvasStatus): Promise<void> {
    await this.redis.client.set(RedisKeys.canvasStatus(), status);
    this.gateway.emitStatus(status);
  }
}
