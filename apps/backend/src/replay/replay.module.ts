import { Module } from '@nestjs/common';
import { SnapshotModule } from '../snapshot/snapshot.module';
import { ReplayController } from './replay.controller';
import { ReplayService } from './replay.service';

/** replay crteža iz snapshot-ova i moves_by_time (samo api, samo čitanje) */
@Module({
  imports: [SnapshotModule],
  controllers: [ReplayController],
  providers: [ReplayService],
})
export class ReplayModule {}
