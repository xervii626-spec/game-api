import { Module } from '@nestjs/common';
import { BigWinService } from './big-win.service';
import { BigWinController } from './big-win.controller';
import { PlayerBigWinsController } from './player-big-wins.controller';
import { SettingsModule } from '../settings/settings.module';
import { AdminEventsModule } from '../admin-events/admin-events.module';
import { AgentEventsModule } from '../agent/agent-events.module';
import { GamesModule } from '../games/games.module';

/**
 * Do not import AuthModule here — WalletModule → BigWinModule and
 * AuthModule → … → WalletModule would create a circular import (AuthModule
 * becomes undefined at boot). JwtAuthGuard works via AppModule's AuthModule.
 */
@Module({
  imports: [
    SettingsModule,
    AdminEventsModule,
    AgentEventsModule,
    GamesModule,
  ],
  controllers: [BigWinController, PlayerBigWinsController],
  providers: [BigWinService],
  exports: [BigWinService],
})
export class BigWinModule {}
