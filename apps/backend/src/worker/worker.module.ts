import { Module } from '@nestjs/common';
import { CassandraModule } from '../cassandra/cassandra.module';
import { ConfigModule } from '../config/config.module';
import { RedisModule } from '../redis/redis.module';
import { SnapshotModule } from '../snapshot/snapshot.module';
import { ZoneLocksModule } from '../zone-locks/zone-locks.module';
import { EventsPersisterService } from './persister/events-persister.service';
import { MoveWriter } from './persister/move-writer';
import { PersisterService } from './persister/persister.service';
import { SnapshotterService } from './snapshotter.service';
import { ZoneSchedulerService } from './zone-scheduler.service';

/** modul za APP_ROLE=worker */
@Module({
  imports: [
    ConfigModule,
    RedisModule,
    CassandraModule,
    SnapshotModule,
    ZoneLocksModule,
  ],
  providers: [
    PersisterService,
    MoveWriter,
    SnapshotterService,
    EventsPersisterService,
    ZoneSchedulerService,
  ],
})
export class WorkerModule {}
