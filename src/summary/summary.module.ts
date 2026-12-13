import { Module } from '@nestjs/common';
import { SummaryService } from './summary.service';
import { SummaryReportService } from './summary-report.service';
import { SettingsModule } from '../settings/settings.module';
import { AgentScopeService } from '../agent/agent-scope.service';
import { AdminSummariesController } from './admin-summaries.controller';
import { AgentSummariesController } from './agent-summaries.controller';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { AgentRolesGuard } from '../agent/agent-roles.guard';

@Module({
  imports: [SettingsModule],
  controllers: [AdminSummariesController, AgentSummariesController],
  providers: [
    SummaryService,
    SummaryReportService,
    AgentScopeService,
    AdminRolesGuard,
    AgentRolesGuard,
  ],
  exports: [SummaryService, SummaryReportService],
})
export class SummaryModule {}
