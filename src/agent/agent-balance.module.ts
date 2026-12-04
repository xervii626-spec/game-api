import { Module } from '@nestjs/common';
import { SubAgentBalanceService } from './sub-agent-balance.service';

@Module({
  providers: [SubAgentBalanceService],
  exports: [SubAgentBalanceService],
})
export class AgentBalanceModule {}
