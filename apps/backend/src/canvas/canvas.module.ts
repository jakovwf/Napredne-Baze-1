import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WalletModule } from '../wallet/wallet.module';
import { SnapshotModule } from '../snapshot/snapshot.module';
import { ZoneLocksModule } from '../zone-locks/zone-locks.module';
import { CanvasController } from './canvas.controller';
import { CanvasGateway } from './canvas.gateway';
import { CanvasService } from './canvas.service';
import { RecoveryService } from './recovery.service';

@Module({
  imports: [AuthModule, SnapshotModule, ZoneLocksModule, WalletModule],
  controllers: [CanvasController],
  providers: [CanvasService, CanvasGateway, RecoveryService],
  exports: [CanvasService, RecoveryService],
})
export class CanvasModule {}
