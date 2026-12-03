import { Global, Module } from '@nestjs/common';
import { AgentEventsService } from './agent-events.service';

/** Global so BigWin (and others) can emit without circular AgentModule imports. */
@Global()
@Module({
  providers: [AgentEventsService],
  exports: [AgentEventsService],
})
export class AgentEventsModule {}
