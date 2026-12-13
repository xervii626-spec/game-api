import { Controller, Get, Post, Put, Body, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { SettingsService } from '../settings/settings.service';
import { SummaryReportService } from './summary-report.service';
import { SummaryService } from './summary.service';
import { PrismaService } from '../prisma/prisma.service';
import { SetFeePercentsDto } from './dto/set-fee-percents.dto';
import type { SummaryPeriod } from './summary-period';

@ApiTags('admin-summaries')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@Roles('admin')
@Controller('admin')
export class AdminSummariesController {
  constructor(
    private readonly reports: SummaryReportService,
    private readonly summaries: SummaryService,
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('settings/fees')
  getFees() {
    return this.settings.getFeePercents();
  }

  @Put('settings/fees')
  setFees(@Body() dto: SetFeePercentsDto) {
    return this.settings.setFeePercents(dto);
  }

  @Get('summaries')
  async list(
    @Query('period') period?: string,
    @Query('date') date?: string,
    @Query('agentId') agentId?: string,
    @Query('masterId') masterId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const agentIds = await this.resolveAgentIds(agentId, masterId);
    return this.reports.list({
      agentIds,
      period: (period as SummaryPeriod) || 'day',
      anchor: date || null,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }

  /** Rebuild bet/win/CUT/deposit/withdraw totals from history into daily summaries. */
  @Post('summaries/rebuild')
  rebuild() {
    return this.summaries.rebuildFromHistory();
  }

  /** Sub agent → that id only. Master → master + downline subs. Else all active. */
  private async resolveAgentIds(
    agentId?: string,
    masterId?: string,
  ): Promise<number[]> {
    if (agentId) {
      const id = Number(agentId);
      return Number.isFinite(id) && id > 0 ? [id] : [];
    }
    if (masterId) {
      const mid = Number(masterId);
      if (!Number.isFinite(mid) || mid <= 0) return [];
      const subs = await this.prisma.adminUser.findMany({
        where: { parentId: mid, role: 'sub_agent', isActive: true },
        select: { id: true },
      });
      return [mid, ...subs.map((s) => s.id)];
    }
    const agents = await this.prisma.adminUser.findMany({
      where: { role: { in: ['master_agent', 'sub_agent'] }, isActive: true },
      select: { id: true },
    });
    return agents.map((a) => a.id);
  }
}
