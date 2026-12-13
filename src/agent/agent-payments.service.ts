import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { WalletBalanceService } from '../wallet/wallet-balance.service';
import { AuditService } from '../audit/audit.service';
import { AgentEventsService } from './agent-events.service';
import { CreateAgentPaymentDto } from './dto/create-agent-payment.dto';
import { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { toDecimal } from '../common/utils/money.util';
import { NotificationsService } from '../notifications/notifications.service';
import { PlayerEventsService } from '../player-events/player-events.service';
import { SubAgentBalanceService } from './sub-agent-balance.service';
import { SummaryService } from '../summary/summary.service';
import { calcDepositFee, calcWithdrawFee } from '../summary/fee.util';

@Injectable()
export class AgentPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly balances: WalletBalanceService,
    private readonly subBalances: SubAgentBalanceService,
    private readonly audit: AuditService,
    private readonly events: AgentEventsService,
    private readonly notifications: NotificationsService,
    private readonly playerEvents: PlayerEventsService,
    private readonly summaries: SummaryService,
  ) {}

  async getRate() {
    const mmkPerUsd = await this.settings.getMmkPerUsd();
    return {
      mmkPerUsd,
      walletCurrency: 'USD',
      displayCurrency: 'MMK',
    };
  }

  /**
   * Sub-agent: request deposit/withdraw for own player → master reviews.
   * Master: deposit/withdraw own direct players immediately (full control).
   */
  async create(agent: AdminJwtPayload, dto: CreateAgentPaymentDto) {
    if (agent.role === 'master_agent') {
      return this.createAsMaster(agent, dto);
    }
    if (agent.role === 'sub_agent') {
      return this.createAsSub(agent, dto);
    }
    throw new ForbiddenException('Agents only');
  }

  private async createAsSub(agent: AdminJwtPayload, dto: CreateAgentPaymentDto) {
    const requester = await this.prisma.adminUser.findUnique({
      where: { id: agent.sub },
      select: { id: true, parentId: true, role: true, isActive: true },
    });
    if (!requester?.isActive || !requester.parentId) {
      throw new BadRequestException('Sub-agent has no master');
    }

    const player = await this.prisma.player.findUnique({
      where: { id: dto.playerId },
    });
    if (!player) throw new NotFoundException('Player not found');
    if (player.agentId !== agent.sub) {
      throw new ForbiddenException('Player is not in your downline');
    }
    if (player.isBlocked) {
      throw new BadRequestException('Player is blocked');
    }

    const { amountUsd, rateUsed } = await this.resolveAmounts(dto);

    if (dto.type === 'withdraw') {
      await this.assertWithdrawBalance(dto.playerId, amountUsd);
    }

    const row = await this.prisma.agentPaymentRequest.create({
      data: {
        requesterId: agent.sub,
        masterId: requester.parentId,
        playerId: dto.playerId,
        type: dto.type,
        status: 'pending',
        amountMmk: dto.amountMmk,
        amountUsd,
        rateUsed,
        method: dto.method,
        reference: dto.reference,
        requesterNote: dto.note,
      },
      include: this.include(),
    });

    await this.audit.log({
      action:
        dto.type === 'deposit'
          ? 'AgentPaymentDepositRequest'
          : 'AgentPaymentWithdrawRequest',
      adminId: agent.sub,
      playerId: dto.playerId,
      request: dto,
      response: { id: row.id, amountUsd, masterId: requester.parentId },
    });

    this.events.emitPayment(
      [requester.parentId, agent.sub],
      `${dto.type}.created`,
    );
    return this.serialize(row);
  }

  /** Master applies deposit/withdraw for own direct players (auto-approved). */
  private async createAsMaster(
    agent: AdminJwtPayload,
    dto: CreateAgentPaymentDto,
  ) {
    const player = await this.prisma.player.findUnique({
      where: { id: dto.playerId },
    });
    if (!player) throw new NotFoundException('Player not found');
    if (player.agentId !== agent.sub) {
      throw new ForbiddenException(
        'Master can only deposit/withdraw own direct players here. Sub-agent players need a request.',
      );
    }
    if (player.isBlocked) {
      throw new BadRequestException('Player is blocked');
    }

    const { amountUsd, rateUsed } = await this.resolveAmounts(dto);

    if (dto.type === 'withdraw') {
      await this.assertWithdrawBalance(dto.playerId, amountUsd);
    }

    const result = await this.prisma.$transaction(async (tx) => {
      let snap;
      let feeUsd = '0.0000';
      let feePercent = '0.0000';
      let creditedUsd = amountUsd;
      if (dto.type === 'deposit') {
        const { depositFeePercent } = await this.settings.getFeePercents();
        const fee = calcDepositFee(amountUsd, depositFeePercent);
        feeUsd = fee.feeUsd;
        feePercent = fee.feePercent;
        creditedUsd = fee.creditedUsd;
        snap = await this.balances.creditReal(dto.playerId, creditedUsd, tx);
        await this.summaries.recordDeposit(
          agent.sub,
          amountUsd,
          feeUsd,
          tx,
        );
      } else if (dto.type === 'withdraw') {
        const { withdrawFeePercent } = await this.settings.getFeePercents();
        const fee = calcWithdrawFee(amountUsd, withdrawFeePercent);
        feeUsd = fee.feeUsd;
        feePercent = fee.feePercent;
        creditedUsd = fee.creditedUsd;
        snap = await this.balances.debitReal(dto.playerId, amountUsd, tx);
        await this.summaries.recordWithdraw(agent.sub, amountUsd, feeUsd, tx);
      } else {
        throw new BadRequestException('Unknown payment type');
      }

      const ledger = await tx.walletLedger.create({
        data: {
          playerId: dto.playerId,
          adminId: agent.sub,
          type:
            dto.type === 'deposit'
              ? 'agent_payment_deposit'
              : 'agent_payment_withdraw',
          amount: creditedUsd,
          balanceAfter: snap.realBalance,
          currency: 'USD',
          note: dto.note ?? `master ${dto.type} (direct)`,
        },
      });

      const row = await tx.agentPaymentRequest.create({
        data: {
          requesterId: agent.sub,
          masterId: agent.sub,
          playerId: dto.playerId,
          type: dto.type,
          status: 'approved',
          amountMmk: dto.amountMmk,
          amountUsd,
          rateUsed,
          feeUsd: new Prisma.Decimal(feeUsd),
          feePercent: new Prisma.Decimal(feePercent),
          creditedUsd: new Prisma.Decimal(creditedUsd),
          method: dto.method,
          reference: dto.reference,
          requesterNote: dto.note,
          reviewedById: agent.sub,
          reviewerNote: 'Master direct control',
          reviewedAt: new Date(),
          ledgerId: ledger.id,
        },
        include: this.include(),
      });

      await this.notifications.createPaymentNotification(
        {
          playerId: dto.playerId,
          paymentType: dto.type,
          action: 'approved',
          amountMmk: dto.amountMmk,
          refType: 'agent_payment_request',
          refId: row.id,
          note: dto.note,
        },
        tx,
      );

      await this.audit.log({
        action:
          dto.type === 'deposit'
            ? 'AgentPaymentDepositDirect'
            : 'AgentPaymentWithdrawDirect',
        adminId: agent.sub,
        playerId: dto.playerId,
        request: dto,
        response: { id: row.id, amountUsd, balance: snap.realBalance },
      });

      return { payment: this.serialize(row), balance: snap };
    });

    this.events.emitPayment([agent.sub], `${dto.type}.approved`);
    this.playerEvents.emitPaymentStatus(dto.playerId, 'approved', {
      id: result.payment.id,
      type: dto.type,
      status: 'approved',
      amountMmk: result.payment.amountMmk,
      amountUsd: result.payment.amountUsd,
    });
    return result.payment;
  }

  async list(
    agent: AdminJwtPayload,
    params: { status?: string; page?: number; limit?: number },
  ) {
    const page = Math.max(params.page ?? 1, 1);
    const take = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const skip = (page - 1) * take;

    const where: Prisma.AgentPaymentRequestWhereInput = {};
    if (agent.role === 'master_agent') {
      // All payments under this master: sub-agent requests + own direct players
      where.masterId = agent.sub;
    } else if (agent.role === 'sub_agent') {
      // Sub sees only requests they made for their players
      where.requesterId = agent.sub;
    } else {
      throw new ForbiddenException('Agents only');
    }
    if (params.status) where.status = params.status;

    const [rows, total] = await Promise.all([
      this.prisma.agentPaymentRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: this.include(),
      }),
      this.prisma.agentPaymentRequest.count({ where }),
    ]);

    return {
      page,
      limit: take,
      total,
      items: rows.map((r) => this.serialize(r)),
    };
  }

  async approve(agent: AdminJwtPayload, id: number, note?: string) {
    if (agent.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can approve');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.agentPaymentRequest.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Request not found');
      if (row.masterId !== agent.sub) {
        throw new ForbiddenException('Not your sub-agent request');
      }
      if (row.status !== 'pending') {
        throw new BadRequestException('Request is not pending');
      }

      const player = await tx.player.findUnique({ where: { id: row.playerId } });
      if (!player) throw new NotFoundException('Player not found');
      if (player.isBlocked) {
        throw new BadRequestException('Player is blocked');
      }

      let snap;
      let feeUsd = '0.0000';
      let feePercent = '0.0000';
      let creditedUsd = row.amountUsd.toString();
      if (row.type === 'deposit') {
        // Agent float by MMK amount only (method ignored).
        await this.subBalances.applyPlayerPayment(
          row.requesterId,
          'deposit',
          row.amountMmk,
          tx,
        );
        const { depositFeePercent } = await this.settings.getFeePercents();
        const fee = calcDepositFee(row.amountUsd.toString(), depositFeePercent);
        feeUsd = fee.feeUsd;
        feePercent = fee.feePercent;
        creditedUsd = fee.creditedUsd;
        snap = await this.balances.creditReal(row.playerId, creditedUsd, tx);
        await this.summaries.recordDeposit(
          player.agentId ?? row.requesterId,
          row.amountUsd.toString(),
          feeUsd,
          tx,
        );
      } else if (row.type === 'withdraw') {
        const { withdrawFeePercent } = await this.settings.getFeePercents();
        const fee = calcWithdrawFee(
          row.amountUsd.toString(),
          withdrawFeePercent,
        );
        feeUsd = fee.feeUsd;
        feePercent = fee.feePercent;
        creditedUsd = fee.creditedUsd;
        snap = await this.balances.debitReal(
          row.playerId,
          row.amountUsd.toString(),
          tx,
        );
        await this.subBalances.applyPlayerPayment(
          row.requesterId,
          'withdraw',
          row.amountMmk,
          tx,
        );
        await this.summaries.recordWithdraw(
          player.agentId ?? row.requesterId,
          row.amountUsd.toString(),
          feeUsd,
          tx,
        );
      } else {
        throw new BadRequestException('Unknown payment type');
      }

      const ledger = await tx.walletLedger.create({
        data: {
          playerId: row.playerId,
          adminId: agent.sub,
          type:
            row.type === 'deposit'
              ? 'agent_payment_deposit'
              : 'agent_payment_withdraw',
          amount: new Prisma.Decimal(creditedUsd),
          balanceAfter: snap.realBalance,
          currency: 'USD',
          note: note ?? `agent ${row.type} #${row.id} approved`,
        },
      });

      const updated = await tx.agentPaymentRequest.update({
        where: { id },
        data: {
          status: 'approved',
          reviewedById: agent.sub,
          reviewerNote: note,
          reviewedAt: new Date(),
          ledgerId: ledger.id,
          feeUsd: new Prisma.Decimal(feeUsd),
          feePercent: new Prisma.Decimal(feePercent),
          creditedUsd: new Prisma.Decimal(creditedUsd),
        },
        include: this.include(),
      });

      await this.notifications.createPaymentNotification(
        {
          playerId: row.playerId,
          paymentType: row.type,
          action: 'approved',
          amountMmk: row.amountMmk.toString(),
          refType: 'agent_payment_request',
          refId: row.id,
          note,
        },
        tx,
      );

      await this.audit.log({
        action: 'AgentPaymentApprove',
        adminId: agent.sub,
        playerId: row.playerId,
        request: { paymentId: id, note },
        response: { balance: snap.realBalance, ledgerId: ledger.id },
      });

      return {
        payment: this.serialize(updated),
        balance: snap,
        ledgerId: ledger.id,
        audience: [row.masterId, row.requesterId],
      };
    });

    this.events.emitPayment(result.audience, 'approved');
    this.playerEvents.emitPaymentStatus(result.payment.playerId, 'approved', {
      id: result.payment.id,
      type: result.payment.type,
      status: 'approved',
      amountMmk: result.payment.amountMmk,
      amountUsd: result.payment.amountUsd,
    });
    return {
      payment: result.payment,
      balance: result.balance,
      ledgerId: result.ledgerId,
    };
  }

  async reject(agent: AdminJwtPayload, id: number, note?: string) {
    if (agent.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can reject');
    }

    const row = await this.prisma.agentPaymentRequest.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Request not found');
    if (row.masterId !== agent.sub) {
      throw new ForbiddenException('Not your sub-agent request');
    }
    if (row.status !== 'pending') {
      throw new BadRequestException('Request is not pending');
    }

    const updated = await this.prisma.agentPaymentRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        reviewedById: agent.sub,
        reviewerNote: note,
        reviewedAt: new Date(),
      },
      include: this.include(),
    });

    await this.notifications.createPaymentNotification({
      playerId: row.playerId,
      paymentType: row.type,
      action: 'rejected',
      amountMmk: row.amountMmk.toString(),
      refType: 'agent_payment_request',
      refId: row.id,
      note,
    });

    await this.audit.log({
      action: 'AgentPaymentReject',
      adminId: agent.sub,
      playerId: row.playerId,
      request: { paymentId: id, note },
      response: { ok: true },
    });

    this.events.emitPayment([row.masterId, row.requesterId], 'rejected');
    const payment = this.serialize(updated);
    this.playerEvents.emitPaymentStatus(row.playerId, 'rejected', {
      id: payment.id,
      type: payment.type,
      status: 'rejected',
      amountMmk: payment.amountMmk,
      amountUsd: payment.amountUsd,
    });
    return payment;
  }

  async cancel(agent: AdminJwtPayload, id: number) {
    if (agent.role !== 'sub_agent') {
      throw new ForbiddenException('Only the requesting sub-agent can cancel');
    }

    const row = await this.prisma.agentPaymentRequest.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Request not found');
    if (row.requesterId !== agent.sub) {
      throw new ForbiddenException('Not your request');
    }
    if (row.status !== 'pending') {
      throw new BadRequestException('Request is not pending');
    }

    const updated = await this.prisma.agentPaymentRequest.update({
      where: { id },
      data: { status: 'cancelled' },
      include: this.include(),
    });

    await this.audit.log({
      action: 'AgentPaymentCancel',
      adminId: agent.sub,
      playerId: row.playerId,
      request: { paymentId: id },
      response: { ok: true },
    });

    this.events.emitPayment([row.masterId, row.requesterId], 'cancelled');
    return this.serialize(updated);
  }

  private async resolveAmounts(dto: CreateAgentPaymentDto) {
    if (toDecimal(dto.amountMmk).lte(0)) {
      throw new BadRequestException('amountMmk must be greater than 0');
    }
    const rateUsed = await this.settings.getMmkPerUsd();
    const amountUsd = this.settings.mmkToUsd(dto.amountMmk, rateUsed);
    if (toDecimal(amountUsd).lte(0)) {
      throw new BadRequestException('Converted USD amount must be > 0');
    }
    return { amountUsd, rateUsed };
  }

  private async assertWithdrawBalance(playerId: number, amountUsd: string) {
    const snap = await this.balances.getSnapshot(playerId);
    if (toDecimal(snap.realBalance).lt(toDecimal(amountUsd))) {
      throw new BadRequestException({
        code: 'NOT_ENOUGH_BALANCE',
        message: 'Not enough USD balance for this withdraw request',
        requiredUsd: amountUsd,
        balanceUsd: snap.realBalance,
      });
    }
  }

  private include() {
    return {
      player: { select: { id: true, username: true, nickname: true } },
      requester: {
        select: { id: true, username: true, displayName: true, role: true },
      },
    } as const;
  }

  private serialize(row: {
    id: number;
    requesterId: number;
    masterId: number;
    playerId: number;
    type: string;
    status: string;
    amountMmk: Prisma.Decimal | string;
    amountUsd: Prisma.Decimal | string;
    rateUsed: Prisma.Decimal | string;
    method: string | null;
    reference: string | null;
    requesterNote: string | null;
    reviewerNote: string | null;
    reviewedById: number | null;
    reviewedAt: Date | null;
    ledgerId: number | null;
    createdAt: Date;
    updatedAt?: Date;
    player?: { id: number; username: string; nickname: string };
    requester?: {
      id: number;
      username: string;
      displayName: string;
      role?: string;
    };
  }) {
    return {
      id: row.id,
      requesterId: row.requesterId,
      masterId: row.masterId,
      playerId: row.playerId,
      type: row.type,
      status: row.status,
      amountMmk: row.amountMmk.toString(),
      amountUsd: row.amountUsd.toString(),
      rateUsed: row.rateUsed.toString(),
      method: row.method,
      reference: row.reference,
      requesterNote: row.requesterNote,
      reviewerNote: row.reviewerNote,
      reviewedById: row.reviewedById,
      reviewedAt: row.reviewedAt,
      ledgerId: row.ledgerId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      isDirectMaster: row.requesterId === row.masterId,
      player: row.player,
      requester: row.requester,
    };
  }
}
