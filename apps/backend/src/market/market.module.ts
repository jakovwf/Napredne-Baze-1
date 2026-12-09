import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MarketController } from './market.controller';
import { MarketService } from './market.service';

/** kupovina piksela od sistema; samo za APP_ROLE=api */
@Module({
  imports: [AuthModule],
  controllers: [MarketController],
  providers: [MarketService],
  exports: [MarketService],
})
export class MarketModule {}
