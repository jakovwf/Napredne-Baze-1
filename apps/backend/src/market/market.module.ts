import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MarketController } from './market.controller';
import { MarketGateway } from './market.gateway';
import { MarketService } from './market.service';

/** kupovina piksela od sistema (REST i socket); samo za APP_ROLE=api */
@Module({
  imports: [AuthModule],
  controllers: [MarketController],
  providers: [MarketService, MarketGateway],
  exports: [MarketService],
})
export class MarketModule {}
