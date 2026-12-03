import { Global, Module } from '@nestjs/common';
import { PlayerEventsService } from './player-events.service';

/** Global so PaymentsService can emit without circular imports. */
@Global()
@Module({
  providers: [PlayerEventsService],
  exports: [PlayerEventsService],
})
export class PlayerEventsModule {}
