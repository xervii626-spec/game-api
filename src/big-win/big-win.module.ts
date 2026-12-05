import { Module } from '@nestjs/common';
import { BigWinService } from './big-win.service';
import { BigWinController } from './big-win.controller';
import { PlayerBigWinsController } from './player-big-wins.controller';
import { SettingsModule } from '../settings/settings.module';
import { AdminEventsModule } from '../admin-events/admin-events.module';
import { AgentEventsModule } from '../agent/agent-events.module';
import { GamesModule } from '../games/games.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [
    SettingsModule,
    AdminEventsModule,
    AgentEventsModule,
    GamesModule,
    AuthModule,
  ],
  controllers: [BigWinController, PlayerBigWinsController],
  providers: [BigWinService],
  exports: [BigWinService],
})
export class BigWinModule {}
