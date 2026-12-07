import { Module } from '@nestjs/common';
import { PresenceService } from './presence.service';
import { PresenceGateway } from './presence.gateway';

/** online status (samo api) */
@Module({
  providers: [PresenceService, PresenceGateway],
})
export class PresenceModule {}
