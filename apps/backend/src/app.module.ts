import { Module } from '@nestjs/common';
import { ConfigModule } from './config/config.module';
import { RedisModule } from './redis/redis.module';
import { CassandraModule } from './cassandra/cassandra.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { CanvasModule } from './canvas/canvas.module';
import { HistoryModule } from './history/history.module';
import { PresenceModule } from './presence/presence.module';
import { ChatModule } from './chat/chat.module';
import { ZonesModule } from './zones/zones.module';
import { ReplayModule } from './replay/replay.module';
import { StatsModule } from './stats/stats.module';
import { WalletModule } from './market/wallet.module';
import { MarketModule } from './market/market.module';

/** modul za APP_ROLE=api */
@Module({
  imports: [
    ConfigModule,
    RedisModule,
    CassandraModule,
    HealthModule,
    AuthModule,
    CanvasModule,
    HistoryModule,
    PresenceModule,
    ChatModule,
    ZonesModule,
    ReplayModule,
    StatsModule,
    WalletModule,
    MarketModule,
  ],
})
export class AppModule {}
