import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { StorageService } from '../storage/storage.service';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AgentService } from './agent.service';
import { AgentPaymentsService } from './agent-payments.service';
import { AgentPaymentMethodsService } from './agent-payment-methods.service';
import { AgentScopeService } from './agent-scope.service';
import { PaymentsService } from '../payments/payments.service';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { AgentRolesGuard } from './agent-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentAdmin } from '../common/decorators/current-admin.decorator';
import { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { CreateSubAgentDto } from './dto/create-sub-agent.dto';
import { UpdateSubAgentDto } from './dto/update-sub-agent.dto';
import { CreateAgentPlayerDto } from './dto/create-agent-player.dto';
import { AgentUpdatePlayerDto } from './dto/agent-update-player.dto';
import { AgentAdjustBalanceDto } from './dto/agent-adjust-balance.dto';
import { AdjustSubAgentBalanceDto } from './dto/adjust-sub-agent-balance.dto';
import { CreateBalanceRequestDto } from './dto/create-balance-request.dto';
import { ReviewBalanceRequestDto } from './dto/review-balance-request.dto';
import { ReviewAgentPaymentDto } from './dto/review-agent-payment.dto';
import { CreateAgentPaymentMethodDto } from './dto/create-agent-payment-method.dto';
import { UpdateAgentPaymentMethodDto } from './dto/update-agent-payment-method.dto';

@ApiTags('agent')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AgentRolesGuard)
@Controller('agent')
export class AgentController {
  constructor(
    private readonly agents: AgentService,
    private readonly payments: AgentPaymentsService,
    private readonly paymentMethods: AgentPaymentMethodsService,
    private readonly playerPayments: PaymentsService,
    private readonly scope: AgentScopeService,
    private readonly storage: StorageService,
  ) {}

  /** Image upload for payment-method logos (multipart, field "file"). */
  @Post('uploads/image')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 4 * 1024 * 1024 },
    }),
  )
  uploadImage(
    @UploadedFile()
    file?: { buffer: Buffer; mimetype: string; originalname: string },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('File is required');
    }
    return this.storage.uploadImage(
      file.buffer,
      file.mimetype,
      file.originalname,
      'methods',
    );
  }

  /** Master = self + sub-agents; sub = self only. */
  private async scopedAgentIds(agent: AdminJwtPayload): Promise<number[]> {
    if (agent.role === 'master_agent') {
      return this.scope.agentIdsInTree(agent.sub);
    }
    return [agent.sub];
  }

  @Get('dashboard/summary')
  summary(@CurrentAdmin() agent: AdminJwtPayload) {
    return this.agents.winLoseSummary(agent);
  }

  @Get('dashboard/activity')
  activity(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.winLoseActivity(
      agent,
      page ? Number(page) : 1,
      limit ? Number(limit) : 20,
    );
  }

  @Get('big-wins')
  bigWins(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listBigWins(
      agent,
      page ? Number(page) : 1,
      limit ? Number(limit) : 30,
    );
  }

  @Get('leaderboard')
  leaderboard(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('metric') metric?: string,
    @Query('period') period?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listLeaderboard(
      agent,
      (metric as 'win' | 'bet' | 'net' | 'biggest') || 'win',
      (period as 'day' | 'week' | 'all') || 'day',
      limit ? Number(limit) : 50,
      startDate || null,
      endDate || null,
    );
  }

  @Roles('master_agent')
  @Get('sub-agents')
  listSubs(@CurrentAdmin() agent: AdminJwtPayload) {
    return this.agents.listSubAgents(agent);
  }

  @Roles('master_agent')
  @Post('sub-agents')
  createSub(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Body() dto: CreateSubAgentDto,
  ) {
    return this.agents.createSubAgent(agent, dto);
  }

  @Roles('master_agent')
  @Patch('sub-agents/:id')
  updateSub(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateSubAgentDto,
  ) {
    return this.agents.updateSubAgent(agent, id, dto);
  }

  @Roles('master_agent')
  @Post('sub-agents/:id/adjust-balance')
  adjustSubBalance(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AdjustSubAgentBalanceDto,
  ) {
    return this.agents.adjustSubAgentBalance(
      agent,
      id,
      dto.direction,
      dto.amountMmk,
      dto.note,
    );
  }

  // ─── Sub-agent float balance requests (MMK) ─────────────────

  @Get('balance-requests')
  listBalanceRequests(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listBalanceRequests(agent, {
      status,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }

  @Roles('sub_agent')
  @Post('balance-requests')
  createBalanceRequest(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Body() dto: CreateBalanceRequestDto,
  ) {
    return this.agents.createBalanceRequest(agent, dto.amountMmk, dto.note);
  }

  @Roles('master_agent')
  @Post('balance-requests/:id/approve')
  approveBalanceRequest(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewBalanceRequestDto,
  ) {
    return this.agents.approveBalanceRequest(agent, id, dto.note);
  }

  @Roles('master_agent')
  @Post('balance-requests/:id/reject')
  rejectBalanceRequest(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewBalanceRequestDto,
  ) {
    return this.agents.rejectBalanceRequest(agent, id, dto.note);
  }

  // ─── Master → Admin float requests ──────────────────────────

  @Roles('master_agent')
  @Get('master-balance-requests')
  listMasterBalanceRequests(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.agents.listMasterBalanceRequestsForAgent(agent, {
      status,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }

  @Roles('master_agent')
  @Post('master-balance-requests')
  createMasterBalanceRequest(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Body() dto: CreateBalanceRequestDto,
  ) {
    return this.agents.createMasterBalanceRequest(
      agent,
      dto.amountMmk,
      dto.note,
    );
  }

  @Get('players')
  listPlayers(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('blocked') blocked?: string,
  ) {
    return this.agents.listPlayers(
      agent,
      page ? Number(page) : 1,
      limit ? Number(limit) : 50,
      { search, blocked },
    );
  }

  @Post('players')
  createPlayer(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Body() dto: CreateAgentPlayerDto,
  ) {
    return this.agents.createPlayer(agent, dto);
  }

  @Patch('players/:id')
  updatePlayer(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AgentUpdatePlayerDto,
  ) {
    return this.agents.updatePlayer(agent, id, dto);
  }

  /** Master only — full deposit/withdraw control. Subs must use payment requests. */
  @Roles('master_agent')
  @Post('players/:id/adjust-balance')
  adjust(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AgentAdjustBalanceDto,
  ) {
    return this.agents.adjustPlayerBalance(
      agent,
      id,
      dto.direction,
      dto.amount,
      dto.note,
    );
  }

  // ─── Agent deposit/withdraw methods (shown to their players) ─

  @Get('payment-methods')
  listPaymentMethods(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('type') type?: string,
  ) {
    return this.paymentMethods.listMine(agent, type);
  }

  @Post('payment-methods')
  createPaymentMethod(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Body() dto: CreateAgentPaymentMethodDto,
  ) {
    return this.paymentMethods.create(agent, dto);
  }

  @Patch('payment-methods/:id')
  updatePaymentMethod(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAgentPaymentMethodDto,
  ) {
    return this.paymentMethods.update(agent, id, dto);
  }

  @Delete('payment-methods/:id')
  removePaymentMethod(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.paymentMethods.remove(agent, id);
  }

  // ─── Player deposit/withdraw: master + sub approve own / downline ─

  @Get('player-payments')
  async listPlayerPayments(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Query('status') status?: string,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const agentIds = await this.scopedAgentIds(agent);
    return this.playerPayments.listForAgent(agentIds, {
      status,
      type,
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 50,
    });
  }

  @Post('player-payments/:id/approve')
  async approvePlayerPayment(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewAgentPaymentDto,
  ) {
    const agentIds = await this.scopedAgentIds(agent);
    return this.playerPayments.approveForAgent(
      id,
      agent.sub,
      agentIds,
      dto.note,
    );
  }

  @Post('player-payments/:id/reject')
  async rejectPlayerPayment(
    @CurrentAdmin() agent: AdminJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ReviewAgentPaymentDto,
  ) {
    const agentIds = await this.scopedAgentIds(agent);
    return this.playerPayments.rejectForAgent(
      id,
      agent.sub,
      agentIds,
      dto.note,
    );
  }

  @Get('payments/rate')
  paymentRate() {
    return this.payments.getRate();
  }
}
