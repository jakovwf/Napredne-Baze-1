import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type {
  LedgerItem,
  PublicUser,
  WalletResponse,
} from '@pixelboard/shared';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { CassandraService } from '../cassandra/cassandra.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';

const LEDGER_LIMIT = 50;

@Controller('wallet')
export class WalletController {
  constructor(
    private readonly lua: LuaScriptsService,
    private readonly db: CassandraService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get()
  @UseGuards(SessionGuard)
  async get(@CurrentUser() user: PublicUser): Promise<WalletResponse> {
    const balance = (await this.lua.run(
      'wallet_balance',
      [RedisKeys.canvasStatus(), RedisKeys.walletBalances()],
      [user.id, this.config.market.startCredits],
    )) as number;
    if (balance < 0) {
      throw new ServiceUnavailableException(
        'Platno se oporavlja, pokušaj ponovo',
      );
    }
    return { balance };
  }

  @Get('ledger')
  @UseGuards(SessionGuard)
  async ledger(@CurrentUser() user: PublicUser): Promise<LedgerItem[]> {
    const res = await this.db.execute(
      'SELECT tx_id, created_at, kind, amount, balance_after, details FROM credit_ledger_by_user WHERE user_id = ? LIMIT ?',
      [user.id, LEDGER_LIMIT],
    );
    return res.rows.map((r) => ({
      id: String(r['tx_id']),
      createdAt: (r['created_at'] as Date).getTime(),
      kind: r['kind'] as string,
      amount: r['amount'] as number,
      balanceAfter: r['balance_after'] as number,
      details: (r['details'] as string | null) ?? '',
    }));
  }
}
