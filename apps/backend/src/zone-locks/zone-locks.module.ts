import { Module } from '@nestjs/common';
import { ZoneLocksService } from './zone-locks.service';

/** zone u Redisu i Cassandri; koriste ga api (REST, oporavak) i worker (scheduler) */
@Module({
  providers: [ZoneLocksService],
  exports: [ZoneLocksService],
})
export class ZoneLocksModule {}
