import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { AdminPaymentsController } from './admin-payments.controller';
import { PlayerEventsController } from '../player-events/player-events.controller';
import { PaymentsService } from './payments.service';
import { SettingsModule } from '../settings/settings.module';
import { WalletModule } from '../wallet/wallet.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { QuestModule } from '../quest/quest.module';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { PlayerSseTicketGuard } from '../player-events/player-sse-ticket.guard';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    SettingsModule,
    WalletModule,
    AuditModule,
    AuthModule,
    QuestModule,
    NotificationsModule,
  ],
  controllers: [
    PaymentsController,
    AdminPaymentsController,
    PlayerEventsController,
  ],
  providers: [PaymentsService, AdminRolesGuard, PlayerSseTicketGuard],
  exports: [PaymentsService],
})
export class PaymentsModule {}

