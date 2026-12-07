import { Module } from '@nestjs/common';
import { StatsController } from './stats.controller';
import { StatsService } from './stats.service';

/** statistika iz counter tabela (samo api, samo čitanje) */
@Module({
  controllers: [StatsController],
  providers: [StatsService],
})
export class StatsModule {}
