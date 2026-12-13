import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { AgentRolesGuard } from '../agent/agent-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentAdmin } from '../common/decorators/current-admin.decorator';
import type { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { AgentScopeService } from '../agent/agent-scope.service';
import { SummaryReportService } from './summary-report.service';
import type { SummaryPeriod } from './summary-period';

@ApiTags('agent-summaries')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AgentRolesGuard)
@Roles('master_agent', 'sub_agent')
@Controller('agent')
export class AgentSummariesController {
  constructor(
    private readonly reports: SummaryReportService,
    private readonly scope: AgentScopeService,
  ) {}

  @Get('summaries')
  async list(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('period') period?: string,
    @Query('date') date?: string,
    @Query('agentId') agentId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    let agentIds: number[];

    if (agent.role === 'sub_agent') {
      // Own players only — no downline filter
      agentIds = [agent.sub];
    } else {
      const tree = await this.scope.agentIdsInTree(agent.sub);
      if (agentId) {
        const id = Number(agentId);
        if (!Number.isFinite(id) || !tree.includes(id)) {
          throw new ForbiddenException('Sub-agent not in your downline');
        }
        agentIds = [id];
      } else {
        agentIds = tree;
      }
    }

    return this.reports.list({
      agentIds,
      period: (period as SummaryPeriod) || 'day',
      anchor: date || null,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }
}
