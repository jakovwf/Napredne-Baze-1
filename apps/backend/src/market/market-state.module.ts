import { Module } from '@nestjs/common';
import { MarketStateService } from './market-state.service';

@Module({
  providers: [MarketStateService],
  exports: [MarketStateService],
})
export class MarketStateModule {}
