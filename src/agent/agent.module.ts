import { Module } from '@nestjs/common';
import { AgentAuthController } from './agent-auth.controller';
import { AgentController } from './agent.controller';
import { AdminAgentsController } from './admin-agents.controller';
import { AgentEventsController } from './agent-events.controller';
import { AgentAuthService } from './agent-auth.service';
import { AgentService } from './agent.service';
import { AgentScopeService } from './agent-scope.service';
import { AgentPaymentsService } from './agent-payments.service';
import { AgentPaymentMethodsService } from './agent-payment-methods.service';
import { AgentRolesGuard } from './agent-roles.guard';
import { AgentSseTicketGuard } from './agent-sse-ticket.guard';
import { AgentEventsModule } from './agent-events.module';
import { AdminModule } from '../admin/admin.module';
import { WalletModule } from '../wallet/wallet.module';
import { AuditModule } from '../audit/audit.module';
import { SettingsModule } from '../settings/settings.module';
import { BigWinModule } from '../big-win/big-win.module';
import { LeaderboardModule } from '../leaderboard/leaderboard.module';
import { PaymentsModule } from '../payments/payments.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageService } from '../storage/storage.service';
import { AgentBalanceModule } from './agent-balance.module';
import { SummaryModule } from '../summary/summary.module';

@Module({
  imports: [
    AdminModule,
    WalletModule,
    AuditModule,
    SettingsModule,
    BigWinModule,
    LeaderboardModule,
    PaymentsModule,
    NotificationsModule,
    AgentEventsModule,
    AgentBalanceModule,
    SummaryModule,
  ],
  controllers: [
    AgentAuthController,
    AgentController,
    AdminAgentsController,
    AgentEventsController,
  ],
  providers: [
    AgentAuthService,
    AgentService,
    AgentScopeService,
    AgentPaymentsService,
    AgentPaymentMethodsService,
    AgentRolesGuard,
    AgentSseTicketGuard,
    StorageService,
  ],
  exports: [AgentService, AgentScopeService, AgentEventsModule],
})
export class AgentModule {}
