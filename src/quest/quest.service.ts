import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WalletBalanceService } from '../wallet/wallet-balance.service';
import { SettingsService } from '../settings/settings.service';
import { AuditService } from '../audit/audit.service';
import { CreateQuestDto } from './dto/create-quest.dto';
import {
  GOAL_BET,
  GOAL_DEPOSIT,
  GOAL_LOGIN,
  GOAL_WIN,
  LOGIN_PERIOD_KEY,
  MONEY_GOALS,
} from './quest-progress.service';
import { formatMoney, toDecimal } from '../common/utils/money.util';
import { parsePagination } from '../common/utils/pagination.util';

@Injectable()
export class QuestService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balances: WalletBalanceService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  // ─── Admin ─────────────────────────────────────────────────

  async create(dto: CreateQuestDto) {
    const target = toDecimal(dto.targetValue);
    const rewardMmk = toDecimal(dto.rewardMmk);
    if (target.lte(0) || rewardMmk.lte(0)) {
      throw new BadRequestException('Target and reward must be > 0');
    }
    if (dto.goalType === GOAL_LOGIN && !Number.isInteger(Number(dto.targetValue))) {
      throw new BadRequestException('Login target must be whole days');
    }

    const rate = await this.settings.getMmkPerUsd();
    const rewardUsd = this.settings.mmkToUsd(formatMoney(rewardMmk), rate);

    const row = await this.prisma.quest.create({
      data: {
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        goalType: dto.goalType,
        targetValue: new Prisma.Decimal(formatMoney(target)),
        rewardUsd: new Prisma.Decimal(formatMoney(rewardUsd)),
        isActive: true,
      },
    });
    return this.serializeQuest(row, rate);
  }

  async listAdmin(params: {
    active?: string;
    page?: number | string;
    limit?: number | string;
  } = {}) {
    const { page, limit, skip } = parsePagination(params);
    const where: Prisma.QuestWhereInput = {};
    if (params.active === 'true') where.isActive = true;
    if (params.active === 'false') where.isActive = false;

    const rate = await this.settings.getMmkPerUsd();
    const [rows, total] = await Promise.all([
      this.prisma.quest.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take: limit,
        include: {
          _count: { select: { progress: true } },
        },
      }),
      this.prisma.quest.count({ where }),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((r) => ({
        ...this.serializeQuest(r, rate),
        playerCount: r._count.progress,
      })),
    };
  }

  async setActive(id: number, isActive: boolean) {
    const row = await this.prisma.quest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Quest not found');
    const updated = await this.prisma.quest.update({
      where: { id },
      data: { isActive },
    });
    const rate = await this.settings.getMmkPerUsd();
    return this.serializeQuest(updated, rate);
  }

  async remove(id: number) {
    const row = await this.prisma.quest.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Quest not found');
    await this.prisma.questProgress.deleteMany({ where: { questId: id } });
    await this.prisma.quest.delete({ where: { id } });
    return { ok: true, id };
  }

  // ─── Player ────────────────────────────────────────────────

  async listForPlayer(playerId: number) {
    const mmkPerUsd = await this.settings.getMmkPerUsd();
    const today = this.settings.yangonDateKey();
    const quests = await this.prisma.quest.findMany({
      where: { isActive: true },
      orderBy: { id: 'desc' },
    });

    const items = [];
    for (const q of quests) {
      const periodKey = this.periodKeyFor(q.goalType, today);
      let progress = await this.prisma.questProgress.findUnique({
        where: {
          playerId_questId_periodKey: {
            playerId,
            questId: q.id,
            periodKey,
          },
        },
      });
      if (!progress) {
        progress = await this.prisma.questProgress.upsert({
          where: {
            playerId_questId_periodKey: {
              playerId,
              questId: q.id,
              periodKey,
            },
          },
          create: {
            playerId,
            questId: q.id,
            periodKey,
            progressValue: new Prisma.Decimal(0),
            status: 'active',
          },
          update: {},
        });
      }

      const target = q.targetValue.toString();
      const progressValue = progress.progressValue.toString();
      const rewardUsd = q.rewardUsd.toString();
      items.push({
        id: q.id,
        title: q.title,
        description: q.description,
        goalType: q.goalType,
        goalLabel: this.goalLabel(q.goalType),
        targetValue: this.formatTarget(q.goalType, target),
        progressValue: this.formatTarget(q.goalType, progressValue),
        targetRaw: formatMoney(target),
        progressRaw: formatMoney(progressValue),
        percent: this.percent(progressValue, target),
        rewardUsd: formatMoney(rewardUsd),
        rewardMmk: this.settings.usdToMmk(rewardUsd, mmkPerUsd),
        status: progress.status,
        canClaim: progress.status === 'claimable',
        playOnly: true,
        periodKey,
        claimedAt: progress.claimedAt?.toISOString() ?? null,
      });
    }

    return { mmkPerUsd, items };
  }

  async claim(playerId: number, questId: number) {
    const quest = await this.prisma.quest.findUnique({ where: { id: questId } });
    if (!quest || !quest.isActive) {
      throw new NotFoundException('Quest not found');
    }

    const today = this.settings.yangonDateKey();
    const periodKey = this.periodKeyFor(quest.goalType, today);

    const progress = await this.prisma.questProgress.findUnique({
      where: {
        playerId_questId_periodKey: { playerId, questId, periodKey },
      },
    });
    if (!progress) {
      throw new BadRequestException('Quest not started');
    }
    if (progress.status === 'claimed') {
      throw new ConflictException('Already claimed');
    }
    if (
      progress.status !== 'claimable' &&
      toDecimal(progress.progressValue.toString()).lt(
        toDecimal(quest.targetValue.toString()),
      )
    ) {
      throw new BadRequestException('Quest not complete yet');
    }

    const rewardUsd = formatMoney(quest.rewardUsd.toString());

    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.questProgress.findUnique({
        where: { id: progress.id },
      });
      if (!locked || locked.status === 'claimed') {
        throw new ConflictException('Already claimed');
      }

      const snap = await this.balances.creditBonusMoney(
        playerId,
        rewardUsd,
        tx,
      );
      const ledger = await tx.walletLedger.create({
        data: {
          playerId,
          type: 'quest_bonus',
          amount: new Prisma.Decimal(rewardUsd),
          balanceAfter: new Prisma.Decimal(snap.bonusMoney),
          currency: 'USD',
          note: `Quest #${questId}: ${quest.title} (play-only)`,
        },
      });

      if (quest.goalType === GOAL_LOGIN) {
        // Reset streak cycle after claim
        const updated = await tx.questProgress.update({
          where: { id: locked.id },
          data: {
            status: 'active',
            progressValue: new Prisma.Decimal(0),
            lastEventDate: null,
            claimedAt: new Date(),
            ledgerId: ledger.id,
          },
        });
        return { snap, updated, claimedAt: updated.claimedAt! };
      }

      const updated = await tx.questProgress.update({
        where: { id: locked.id },
        data: {
          status: 'claimed',
          claimedAt: new Date(),
          ledgerId: ledger.id,
        },
      });
      return { snap, updated, claimedAt: updated.claimedAt! };
    });

    await this.audit.log({
      action: 'QuestClaim',
      playerId,
      request: { questId, rewardUsd, periodKey },
      response: { bonusMoney: result.snap.bonusMoney },
    });

    const mmkPerUsd = await this.settings.getMmkPerUsd();
    return {
      questId,
      rewardUsd,
      rewardMmk: this.settings.usdToMmk(rewardUsd, mmkPerUsd),
      playOnly: true,
      balance: result.snap,
      claimedAt: result.claimedAt.toISOString(),
    };
  }

  private periodKeyFor(goalType: string, today: string): string {
    if (goalType === GOAL_LOGIN) return LOGIN_PERIOD_KEY;
    if ((MONEY_GOALS as readonly string[]).includes(goalType)) return today;
    return today;
  }

  private goalLabel(goalType: string): string {
    if (goalType === GOAL_BET) return 'Bet MMK';
    if (goalType === GOAL_WIN) return 'Win MMK';
    if (goalType === GOAL_DEPOSIT) return 'Deposit MMK';
    if (goalType === GOAL_LOGIN) return 'Login days';
    return goalType;
  }

  private formatTarget(goalType: string, value: string): string {
    if (goalType === GOAL_LOGIN) {
      const n = Math.floor(Number(value));
      return Number.isFinite(n) ? String(n) : value;
    }
    const n = Number(value);
    if (!Number.isFinite(n)) return value;
    return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  }

  private percent(progress: string, target: string): number {
    const t = Number(target);
    if (!t || !Number.isFinite(t) || t <= 0) return 0;
    return Math.min(100, Math.round((Number(progress) / t) * 100));
  }

  private serializeQuest(
    row: {
      id: number;
      title: string;
      description: string | null;
      goalType: string;
      targetValue: Prisma.Decimal | string;
      rewardUsd: Prisma.Decimal | string;
      isActive: boolean;
      createdAt: Date;
    },
    mmkPerUsd: string,
  ) {
    const rewardUsd = formatMoney(row.rewardUsd.toString());
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      goalType: row.goalType,
      goalLabel: this.goalLabel(row.goalType),
      targetValue: formatMoney(row.targetValue.toString()),
      targetDisplay: this.formatTarget(
        row.goalType,
        row.targetValue.toString(),
      ),
      rewardUsd,
      rewardMmk: this.settings.usdToMmk(rewardUsd, mmkPerUsd),
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
