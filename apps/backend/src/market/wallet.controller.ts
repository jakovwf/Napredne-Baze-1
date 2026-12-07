import {
  Controller,
  Get,
  Inject,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { PublicUser, WalletResponse } from '@pixelboard/shared';
import { CurrentUser, SessionGuard } from '../auth/session.guard';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { RedisKeys } from '../redis/keys';
import { LuaScriptsService } from '../redis/lua-scripts.service';

@Controller('wallet')
export class WalletController {
  constructor(
    private readonly lua: LuaScriptsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** krediti prijavljenog korisnika */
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
}
