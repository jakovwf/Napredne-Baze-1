import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ZoneLocksModule } from '../zone-locks/zone-locks.module';
import { ZonesController } from './zones.controller';
import { ZonesGateway } from './zones.gateway';

/** REST i socket za zone (samo api) */
@Module({
  imports: [AuthModule, ZoneLocksModule],
  controllers: [ZonesController],
  providers: [ZonesGateway],
})
export class ZonesModule {}
