import { Module } from '@nestjs/common';
import { AnnouncementService } from './announcement.service';
import { AnnouncementWorkerService } from './announcement-worker.service';
import { AnnouncementController } from './announcement.controller';
import { AdminAnnouncementsController } from './admin-announcements.controller';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { AgentScopeService } from '../agent/agent-scope.service';
import { PushModule } from '../push/push.module';

@Module({
  imports: [PushModule],
  controllers: [AnnouncementController, AdminAnnouncementsController],
  providers: [
    AnnouncementService,
    AnnouncementWorkerService,
    AdminRolesGuard,
    AgentScopeService,
  ],
  exports: [AnnouncementService],
})
export class AnnouncementModule {}
