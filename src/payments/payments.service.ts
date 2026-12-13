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
import { CreatePaymentDto } from './dto/create-payment.dto';
import { toDecimal } from '../common/utils/money.util';
import { AdminEventsService } from '../admin-events/admin-events.service';
import { AgentEventsService } from '../agent/agent-events.service';
import { PlayerEventsService } from '../player-events/player-events.service';
import { QuestProgressService } from '../quest/quest-progress.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SubAgentBalanceService } from '../agent/sub-agent-balance.service';
import { rewriteLocalMediaUrl } from '../common/utils/media-url.util';
import { SummaryService } from '../summary/summary.service';
import { calcDepositFee, calcWithdrawFee } from '../summary/fee.util';

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly balances: WalletBalanceService,
    private readonly subBalances: SubAgentBalanceService,
    private readonly audit: AuditService,
    private readonly adminEvents: AdminEventsService,
    private readonly agentEvents: AgentEventsService,
    private readonly playerEvents: PlayerEventsService,
    private readonly questProgress: QuestProgressService,
    private readonly notifications: NotificationsService,
    private readonly summaries: SummaryService,
  ) {}

  async getRate() {
    const mmkPerUsd = await this.settings.getMmkPerUsd();
    return {
      mmkPerUsd,
      walletCurrency: 'USD',
      displayCurrency: 'MMK',
      example: {
        mmk: '45000',
        usd: this.settings.mmkToUsd('45000', mmkPerUsd),
      },
    };
  }

  /** Active deposit/withdraw methods from the player's owner agent */
  async listMethodsForPlayer(playerId: number, type?: string) {
    const player = await this.prisma.player.findUnique({
      where: { id: playerId },
      select: { id: true, agentId: true },
    });
    if (!player) throw new NotFoundException('Player not found');
    if (!player.agentId) {
      return { agentId: null, items: [] as ReturnType<PaymentsService['serializeMethod']>[] };
    }

    const where: Prisma.AgentPaymentMethodWhereInput = {
      agentId: player.agentId,
      isActive: true,
    };
    if (type === 'deposit' || type === 'withdraw') where.type = type;

    const items = await this.prisma.agentPaymentMethod.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });

    return {
      agentId: player.agentId,
      items: items.map((m) => this.serializeMethod(m)),
    };
  }

  async createDeposit(playerId: number, dto: CreatePaymentDto) {
    return this.createRequest(playerId, 'deposit', dto);
  }

  async createWithdraw(playerId: number, dto: CreatePaymentDto) {
    const rate = await this.settings.getMmkPerUsd();
    const amountUsd = this.settings.mmkToUsd(dto.amountMmk, rate);
    if (toDecimal(amountUsd).lte(0)) {
      throw new BadRequestException('Converted USD amount must be > 0');
    }

    // Cash withdraw uses realBalance only — bonusMoney (daily login / quests)
    // is play-only and cannot be withdrawn.
    const snap = await this.balances.getSnapshot(playerId);
    if (toDecimal(snap.realBalance).lt(toDecimal(amountUsd))) {
      throw new BadRequestException({
        code: 'NOT_ENOUGH_BALANCE',
        message:
          'Not enough cash balance for withdraw. Play bonus cannot be withdrawn.',
        requiredUsd: amountUsd,
        balanceUsd: snap.realBalance,
        bonusMoney: snap.bonusMoney,
      });
    }

    return this.createRequest(playerId, 'withdraw', dto, rate, amountUsd);
  }

  private async createRequest(
    playerId: number,
    type: 'deposit' | 'withdraw',
    dto: CreatePaymentDto,
    rate?: string,
    amountUsd?: string,
  ) {
    const player = await this.prisma.player.findUnique({ where: { id: playerId } });
    if (!player) throw new NotFoundException('Player not found');
    if (player.isBlocked) {
      throw new BadRequestException('Player is blocked');
    }
    if (!player.agentId) {
      throw new BadRequestException(
        'No owner agent assigned. Contact support before depositing.',
      );
    }

    if (toDecimal(dto.amountMmk).lte(0)) {
      throw new BadRequestException('amountMmk must be greater than 0');
    }
    if (type === 'deposit' && toDecimal(dto.amountMmk).lt(5000)) {
      throw new BadRequestException('Minimum deposit is 5000 MMK');
    }

    const method = await this.prisma.agentPaymentMethod.findUnique({
      where: { id: dto.methodId },
    });
    if (
      !method ||
      !method.isActive ||
      method.agentId !== player.agentId ||
      method.type !== type
    ) {
      throw new BadRequestException(
        `Selected ${type} method is not available from your agent`,
      );
    }
    if (type === 'deposit' && !method.phone) {
      throw new BadRequestException('Deposit method has no receive phone');
    }

    const rateUsed = rate ?? (await this.settings.getMmkPerUsd());
    const usd =
      amountUsd ?? this.settings.mmkToUsd(dto.amountMmk, rateUsed);

    if (toDecimal(usd).lte(0)) {
      throw new BadRequestException('Converted USD amount must be > 0');
    }

    const row = await this.prisma.paymentRequest.create({
      data: {
        playerId,
        agentId: player.agentId,
        methodId: method.id,
        type,
        status: 'pending',
        amountMmk: dto.amountMmk,
        amountUsd: usd,
        rateUsed,
        method: method.name,
        methodPhone: method.phone,
        reference: dto.reference,
        playerNote: dto.playerNote,
      },
    });

    await this.audit.log({
      action: type === 'deposit' ? 'PaymentDepositRequest' : 'PaymentWithdrawRequest',
      playerId,
      request: dto,
      response: {
        id: row.id,
        amountUsd: usd,
        rateUsed,
        agentId: player.agentId,
        methodId: method.id,
      },
    });

    this.adminEvents.emitPayment(`${type}.created`);
    const audience = await this.agentEvents.audienceForPlayerAgent(
      player.agentId,
    );
    this.agentEvents.emitPayment(audience, `${type}.created`);
    return this.serialize(row);
  }

  async listMine(playerId: number, page = 1, limit = 20) {
    return this.list({ playerId, page, limit });
  }

  async list(params: {
    playerId?: number;
    agentId?: number;
    agentIds?: number[];
    status?: string;
    type?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(params.page ?? 1, 1);
    const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    const skip = (page - 1) * limit;

    const where: Prisma.PaymentRequestWhereInput = {};
    if (params.playerId) where.playerId = params.playerId;
    if (params.agentIds?.length) {
      where.agentId = { in: params.agentIds };
    } else if (params.agentId) {
      where.agentId = params.agentId;
    }
    if (params.status) where.status = params.status;
    if (params.type) where.type = params.type;

    const [items, total] = await Promise.all([
      this.prisma.paymentRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          player: { select: { id: true, username: true, nickname: true } },
          agent: {
            select: { id: true, username: true, displayName: true },
          },
        },
      }),
      this.prisma.paymentRequest.count({ where }),
    ]);

    return {
      page,
      limit,
      total,
      items: items.map((r) => this.serialize(r)),
    };
  }

  /**
   * Agent lists player deposit/withdraw requests.
   * Pass the caller's tree (self, or self+subs for master).
   */
  async listForAgent(
    agentIds: number[],
    params: { status?: string; type?: string; page?: number; limit?: number },
  ) {
    return this.list({
      agentIds,
      status: params.status,
      type: params.type,
      page: params.page,
      limit: params.limit,
    });
  }

  async approveForAgent(
    id: number,
    reviewerId: number,
    allowedAgentIds: number[],
    adminNote?: string,
  ) {
    await this.assertOwnedByAgent(id, allowedAgentIds);
    return this.approve(id, reviewerId, adminNote);
  }

  async rejectForAgent(
    id: number,
    reviewerId: number,
    allowedAgentIds: number[],
    adminNote?: string,
  ) {
    await this.assertOwnedByAgent(id, allowedAgentIds);
    return this.reject(id, reviewerId, adminNote);
  }

  private async assertOwnedByAgent(id: number, allowedAgentIds: number[]) {
    const row = await this.prisma.paymentRequest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Payment request not found');
    if (row.agentId == null || !allowedAgentIds.includes(row.agentId)) {
      throw new ForbiddenException('Not your player payment request');
    }
  }

  async getOne(id: number, playerId?: number) {
    const row = await this.prisma.paymentRequest.findUnique({
      where: { id },
      include: {
        player: { select: { id: true, username: true, nickname: true } },
      },
    });
    if (!row) throw new NotFoundException('Payment request not found');
    if (playerId != null && row.playerId !== playerId) {
      throw new NotFoundException('Payment request not found');
    }
    return this.serialize(row);
  }

  async cancelMine(playerId: number, id: number) {
    const row = await this.prisma.paymentRequest.findUnique({ where: { id } });
    if (!row || row.playerId !== playerId) {
      throw new NotFoundException('Payment request not found');
    }
    if (row.status !== 'pending') {
      throw new BadRequestException('Only pending requests can be cancelled');
    }

    const updated = await this.prisma.paymentRequest.update({
      where: { id },
      data: { status: 'cancelled' },
    });
    this.adminEvents.emitPayment('cancelled');
    const audience = await this.agentEvents.audienceForPlayerAgent(row.agentId);
    this.agentEvents.emitPayment(audience, 'cancelled');
    return this.serialize(updated);
  }

  async approve(id: number, adminId: number, adminNote?: string) {
    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: number; status: string }[]>`
        SELECT id, status FROM payment_requests WHERE id = ${id} FOR UPDATE
      `;
      const locked = rows[0];
      if (!locked) throw new NotFoundException('Payment request not found');
      if (locked.status !== 'pending') {
        throw new BadRequestException('Request is not pending');
      }

      const row = await tx.paymentRequest.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Payment request not found');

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
        // Agent float (master or sub): debit by MMK amount (method ignored).
        await this.subBalances.applyPlayerPayment(
          row.agentId,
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
          row.agentId ?? player.agentId,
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
          row.agentId,
          'withdraw',
          row.amountMmk,
          tx,
        );
        await this.summaries.recordWithdraw(
          row.agentId ?? player.agentId,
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
          adminId,
          type:
            row.type === 'deposit' ? 'payment_deposit' : 'payment_withdraw',
          amount: new Prisma.Decimal(creditedUsd),
          balanceAfter: snap.realBalance,
          currency: 'USD',
          note: adminNote ?? `${row.type} #${row.id} approved`,
        },
      });

      const updated = await tx.paymentRequest.update({
        where: { id },
        data: {
          status: 'approved',
          adminId,
          adminNote,
          reviewedAt: new Date(),
          ledgerId: ledger.id,
          feeUsd: new Prisma.Decimal(feeUsd),
          feePercent: new Prisma.Decimal(feePercent),
          creditedUsd: new Prisma.Decimal(creditedUsd),
        },
        include: {
          player: { select: { id: true, username: true, nickname: true } },
        },
      });

      await this.notifications.createPaymentNotification(
        {
          playerId: row.playerId,
          paymentType: row.type,
          action: 'approved',
          amountMmk: row.amountMmk.toString(),
          refType: 'payment_request',
          refId: row.id,
          note: adminNote,
        },
        tx,
      );

      await this.audit.log({
        action: 'PaymentApprove',
        playerId: row.playerId,
        adminId,
        request: { paymentId: id, adminNote },
        response: { balance: snap.realBalance, ledgerId: ledger.id },
      });

      return {
        payment: this.serialize(updated),
        balance: snap,
        ledgerId: ledger.id,
        playerId: row.playerId,
        agentId: row.agentId,
        type: row.type,
        amountMmk: row.amountMmk.toString(),
      };
    });
    await this.emitPaymentReviewed({
      action: 'approved',
      playerId: result.playerId,
      agentId: result.agentId,
      payment: result.payment,
    });
    if (result.type === 'deposit') {
      void this.questProgress.onDepositMmk(result.playerId, result.amountMmk);
    }
    return {
      payment: result.payment,
      balance: result.balance,
      ledgerId: result.ledgerId,
    };
  }

  async reject(id: number, adminId: number, adminNote?: string) {
    const row = await this.prisma.paymentRequest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Payment request not found');
    if (row.status !== 'pending') {
      throw new BadRequestException('Request is not pending');
    }

    const updated = await this.prisma.paymentRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        adminId,
        adminNote,
        reviewedAt: new Date(),
      },
      include: {
        player: { select: { id: true, username: true, nickname: true } },
      },
    });

    await this.notifications.createPaymentNotification({
      playerId: row.playerId,
      paymentType: row.type,
      action: 'rejected',
      amountMmk: row.amountMmk.toString(),
      refType: 'payment_request',
      refId: row.id,
      note: adminNote,
    });

    await this.audit.log({
      action: 'PaymentReject',
      playerId: row.playerId,
      adminId,
      request: { paymentId: id, adminNote },
      response: { ok: true },
    });

    const payment = this.serialize(updated);
    await this.emitPaymentReviewed({
      action: 'rejected',
      playerId: row.playerId,
      agentId: row.agentId,
      payment,
    });
    return payment;
  }

  /**
   * One SSE each to admin (broadcast), owning agent (+ master), and player.
   * Only on approve / reject — create/cancel stay admin-list refresh only.
   */
  private async emitPaymentReviewed(opts: {
    action: 'approved' | 'rejected';
    playerId: number;
    agentId: number | null | undefined;
    payment: {
      id: number;
      type: string;
      status: string;
      amountMmk: string;
      amountUsd: string;
    };
  }) {
    this.adminEvents.emitPayment(opts.action);

    const audience = await this.agentEvents.audienceForPlayerAgent(
      opts.agentId,
    );
    this.agentEvents.emitPayment(audience, opts.action);

    this.playerEvents.emitPaymentStatus(opts.playerId, opts.action, {
      id: opts.payment.id,
      type: opts.payment.type,
      status: opts.payment.status,
      amountMmk: opts.payment.amountMmk,
      amountUsd: opts.payment.amountUsd,
    });
  }

  async setRate(adminId: number, mmkPerUsd: string) {
    try {
      const result = await this.settings.setMmkPerUsd(mmkPerUsd);
      await this.audit.log({
        action: 'SetFxRate',
        adminId,
        request: { mmkPerUsd },
        response: result,
      });
      this.adminEvents.emitRate();
      return result;
    } catch {
      throw new BadRequestException('mmkPerUsd must be a positive number');
    }
  }

  private serializeMethod(row: {
    id: number;
    agentId: number;
    type: string;
    name: string;
    phone: string | null;
    accountName: string | null;
    logoUrl?: string | null;
    isActive: boolean;
    sortOrder: number;
  }) {
    return {
      id: row.id,
      agentId: row.agentId,
      type: row.type,
      name: row.name,
      phone: row.phone,
      accountName: row.accountName,
      logoUrl: rewriteLocalMediaUrl(row.logoUrl ?? null),
      isActive: row.isActive,
      sortOrder: row.sortOrder,
      short: row.name.slice(0, 4).toUpperCase(),
    };
  }

  private serialize(
    row: {
      id: number;
      playerId: number;
      agentId?: number | null;
      methodId?: number | null;
      type: string;
      status: string;
      amountMmk: Prisma.Decimal | string;
      amountUsd: Prisma.Decimal | string;
      rateUsed: Prisma.Decimal | string;
      method: string | null;
      methodPhone?: string | null;
      reference: string | null;
      playerNote: string | null;
      adminId: number | null;
      adminNote: string | null;
      reviewedAt: Date | null;
      ledgerId: number | null;
      createdAt: Date;
      updatedAt?: Date;
      player?: { id: number; username: string; nickname: string };
      agent?: {
        id: number;
        username: string;
        displayName: string;
      } | null;
    },
  ) {
    return {
      id: row.id,
      playerId: row.playerId,
      agentId: row.agentId ?? null,
      methodId: row.methodId ?? null,
      type: row.type,
      status: row.status,
      amountMmk: row.amountMmk.toString(),
      amountUsd: row.amountUsd.toString(),
      rateUsed: row.rateUsed.toString(),
      method: row.method,
      methodPhone: row.methodPhone ?? null,
      reference: row.reference,
      playerNote: row.playerNote,
      adminId: row.adminId,
      adminNote: row.adminNote,
      reviewedAt: row.reviewedAt,
      ledgerId: row.ledgerId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      player: row.player,
      agent: row.agent
        ? {
            id: row.agent.id,
            username: row.agent.username,
            displayName: row.agent.displayName,
          }
        : null,
    };
  }
}
