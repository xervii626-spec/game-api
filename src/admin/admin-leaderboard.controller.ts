import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AdminJwtAuthGuard } from './admin-jwt-auth.guard';
import { AdminRolesGuard } from './admin-roles.guard';
import {
  LeaderboardService,
  LeaderboardMetric,
} from '../leaderboard/leaderboard.service';
import { LeaderboardPeriod } from '../leaderboard/leaderboard-period';

@ApiTags('admin-leaderboard')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@Controller('admin/leaderboard')
export class AdminLeaderboardController {
  constructor(private readonly boards: LeaderboardService) {}

  /**
   * Global board — all players, names unmasked.
   * Preset: period=day|week|all
   * Custom: startDate=YYYY-MM-DD (& optional endDate; omit end = one day)
   */
  @Get()
  list(
    @Query('metric') metric?: string,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
  ) {
    return this.boards.list({
      metric: (metric as LeaderboardMetric) || 'win',
      period: (period as LeaderboardPeriod) || 'day',
      startDate: startDate || null,
      endDate: endDate || null,
      limit: limit ? Number(limit) : 50,
      maskNames: false,
    });
  }
}
