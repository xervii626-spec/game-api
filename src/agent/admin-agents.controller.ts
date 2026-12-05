import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AgentService } from './agent.service';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentAdmin } from '../common/decorators/current-admin.decorator';
import { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { CreateMasterAgentDto } from './dto/create-master-agent.dto';
import { UpdateMasterAgentDto } from './dto/update-master-agent.dto';
import { AdjustMasterAgentBalanceDto } from './dto/adjust-master-agent-balance.dto';
import { ReviewBalanceRequestDto } from './dto/review-balance-request.dto';

/** Platform admin manages Master Agents. */
@ApiTags('admin-agents')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@Roles('admin')
@Controller('admin/agents')
export class AdminAgentsController {
  constructor(private readonly agents: AgentService) {}

  @Get()
  list(
    @Query('search') search?: string,
    @Query('active') active?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listMasterAgents({ search, active, page, limit });
  }

  @Get('subs')
  listSubs() {
    return this.agents.listAllSubAgents();
  }

  @Get('balance-requests')
  listBalanceRequests(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listMasterBalanceRequests({
      status,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }

  @Post('balance-requests/:id/approve')
  approveBalanceRequest(
    @CurrentAdmin() admin: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewBalanceRequestDto,
  ) {
    return this.agents.approveMasterBalanceRequest(admin.sub, id, dto.note);
  }

  @Post('balance-requests/:id/reject')
  rejectBalanceRequest(
    @CurrentAdmin() admin: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewBalanceRequestDto,
  ) {
    return this.agents.rejectMasterBalanceRequest(admin.sub, id, dto.note);
  }

  @Post()
  create(@Body() dto: CreateMasterAgentDto) {
    return this.agents.createMasterAgent(dto);
  }

  @Patch(':id')
  update(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateMasterAgentDto,
  ) {
    return this.agents.updateMasterAgent(id, dto);
  }

  @Post(':id/adjust-balance')
  adjustBalance(
    @CurrentAdmin() admin: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AdjustMasterAgentBalanceDto,
  ) {
    return this.agents.adjustMasterAgentBalance(
      id,
      dto.direction,
      dto.amountMmk,
      dto.note,
      admin.sub,
    );
  }

  @Patch(':id/activate')
  activate(@Param('id', ParseIntPipe) id: number) {
    return this.agents.setMasterActive(id, true);
  }

  @Patch(':id/deactivate')
  deactivate(@Param('id', ParseIntPipe) id: number) {
    return this.agents.setMasterActive(id, false);
  }
}
