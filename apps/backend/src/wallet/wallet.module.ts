import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { WalletStateService } from './wallet-state.service';
import { WalletController } from './wallet.controller';

@Module({
  imports: [AuthModule],
  controllers: [WalletController],
  providers: [WalletStateService],
  exports: [WalletStateService],
})
export class WalletModule {}
