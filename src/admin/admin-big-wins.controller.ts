import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BigWinService } from '../big-win/big-win.service';
import { AdminJwtAuthGuard } from './admin-jwt-auth.guard';
import { AdminRolesGuard } from './admin-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@ApiTags('admin-big-wins')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@Roles('admin')
@Controller('admin/big-wins')
export class AdminBigWinsController {
  constructor(private readonly bigWins: BigWinService) {}

  @Get()
  list(@Query('page') page?: string, @Query('limit') limit?: string) {
    return this.bigWins.listAdmin({
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }
}
