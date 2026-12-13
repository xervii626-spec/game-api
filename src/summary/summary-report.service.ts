import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { parsePagination } from '../common/utils/pagination.util';
import { formatMoney, toDecimal } from '../common/utils/money.util';
import { assertDateKey, yangonDateKey } from '../leaderboard/leaderboard-period';
import {
  listBuckets,
  resolveBucket,
  type SummaryPeriod,
} from './summary-period';

export type SummaryRow = {
  periodKey: string;
  label: string;
  startKey: string;
  endKey: string;
  totalBetUsd: string;
  totalWinUsd: string;
  agentResultUsd: string;
  playerNetUsd: string;
  totalWinFeeUsd: string;
  totalDepositUsd: string;
  totalDepositFeeUsd: string;
  totalWithdrawUsd: string;
  totalWithdrawFeeUsd: string;
  totalFeeUsd: string;
  totalBetMmk: string;
  totalWinMmk: string;
  agentResultMmk: string;
  totalFeeMmk: string;
  betCount: number;
  winCount: number;
  depositCount: number;
  withdrawCount: number;
};

@Injectable()
export class SummaryReportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  async list(params: {
    agentIds: number[];
    period: SummaryPeriod;
    anchor?: string | null;
    page?: number;
    limit?: number;
  }) {
    const period = params.period;
    if (!['day', 'week', 'month'].includes(period)) {
      throw new BadRequestException('period must be day|week|month');
    }
    const { page, limit, skip } = parsePagination({
      page: params.page,
      limit: params.limit,
    });
    const mmkPerUsd = await this.settings.getMmkPerUsd();
    const today = yangonDateKey();
    const agentIds = params.agentIds.filter((id) => id > 0);

    if (agentIds.length === 0) {
      return {
        period,
        page,
        limit,
        total: 0,
        mmkPerUsd,
        timezone: 'Asia/Yangon',
        items: [] as SummaryRow[],
      };
    }

    if (params.anchor) {
      const bucket = resolveBucket(period, assertDateKey(params.anchor), today);
      const row = await this.aggregateRange(agentIds, bucket.startKey, bucket.endKey);
      return {
        period,
        page: 1,
        limit: 1,
        total: 1,
        mmkPerUsd,
        timezone: 'Asia/Yangon',
        items: [this.toRow(bucket, row, mmkPerUsd)],
      };
    }

    const earliest = await this.prisma.agentDailySummary.findFirst({
      where: { agentId: { in: agentIds } },
      orderBy: { dateKey: 'asc' },
      select: { dateKey: true },
    });
    const buckets = listBuckets(period, earliest?.dateKey ?? null, today);
    const total = buckets.length;
    const pageBuckets = buckets.slice(skip, skip + limit);

    const items: SummaryRow[] = [];
    for (const b of pageBuckets) {
      const agg = await this.aggregateRange(agentIds, b.startKey, b.endKey);
      items.push(this.toRow(b, agg, mmkPerUsd));
    }

    return {
      period,
      page,
      limit,
      total,
      mmkPerUsd,
      timezone: 'Asia/Yangon',
      items,
    };
  }

  private async aggregateRange(
    agentIds: number[],
    startKey: string,
    endKey: string,
  ) {
    const fallback = await this.prisma.$queryRaw<
      Array<{
        total_bet_usd: Prisma.Decimal | null;
        total_win_usd: Prisma.Decimal | null;
        total_win_fee_usd: Prisma.Decimal | null;
        total_deposit_usd: Prisma.Decimal | null;
        total_deposit_fee_usd: Prisma.Decimal | null;
        total_withdraw_usd: Prisma.Decimal | null;
        total_withdraw_fee_usd: Prisma.Decimal | null;
        bet_count: bigint | number | null;
        win_count: bigint | number | null;
        deposit_count: bigint | number | null;
        withdraw_count: bigint | number | null;
      }>
    >`
      SELECT
        COALESCE(SUM(total_bet_usd), 0) AS total_bet_usd,
        COALESCE(SUM(total_win_usd), 0) AS total_win_usd,
        COALESCE(SUM(total_win_fee_usd), 0) AS total_win_fee_usd,
        COALESCE(SUM(total_deposit_usd), 0) AS total_deposit_usd,
        COALESCE(SUM(total_deposit_fee_usd), 0) AS total_deposit_fee_usd,
        COALESCE(SUM(total_withdraw_usd), 0) AS total_withdraw_usd,
        COALESCE(SUM(total_withdraw_fee_usd), 0) AS total_withdraw_fee_usd,
        COALESCE(SUM(bet_count), 0) AS bet_count,
        COALESCE(SUM(win_count), 0) AS win_count,
        COALESCE(SUM(deposit_count), 0) AS deposit_count,
        COALESCE(SUM(withdraw_count), 0) AS withdraw_count
      FROM agent_daily_summaries
      WHERE agent_id IN (${Prisma.join(agentIds)})
        AND date_key >= ${startKey}
        AND date_key <= ${endKey}
    `;
    const r = fallback[0];
    return {
      totalBetUsd: r?.total_bet_usd ?? new Prisma.Decimal(0),
      totalWinUsd: r?.total_win_usd ?? new Prisma.Decimal(0),
      totalWinFeeUsd: r?.total_win_fee_usd ?? new Prisma.Decimal(0),
      totalDepositUsd: r?.total_deposit_usd ?? new Prisma.Decimal(0),
      totalDepositFeeUsd: r?.total_deposit_fee_usd ?? new Prisma.Decimal(0),
      totalWithdrawUsd: r?.total_withdraw_usd ?? new Prisma.Decimal(0),
      totalWithdrawFeeUsd: r?.total_withdraw_fee_usd ?? new Prisma.Decimal(0),
      betCount: Number(r?.bet_count ?? 0),
      winCount: Number(r?.win_count ?? 0),
      depositCount: Number(r?.deposit_count ?? 0),
      withdrawCount: Number(r?.withdraw_count ?? 0),
    };
  }

  private toRow(
    bucket: { periodKey: string; label: string; startKey: string; endKey: string },
    agg: {
      totalBetUsd: Prisma.Decimal;
      totalWinUsd: Prisma.Decimal;
      totalWinFeeUsd: Prisma.Decimal;
      totalDepositUsd: Prisma.Decimal;
      totalDepositFeeUsd: Prisma.Decimal;
      totalWithdrawUsd: Prisma.Decimal;
      totalWithdrawFeeUsd: Prisma.Decimal;
      betCount: number;
      winCount: number;
      depositCount: number;
      withdrawCount: number;
    },
    mmkPerUsd: string,
  ): SummaryRow {
    const bet = formatMoney(agg.totalBetUsd);
    const win = formatMoney(agg.totalWinUsd);
    const winFee = formatMoney(agg.totalWinFeeUsd);
    const deposit = formatMoney(agg.totalDepositUsd);
    const depositFee = formatMoney(agg.totalDepositFeeUsd);
    const withdraw = formatMoney(agg.totalWithdrawUsd);
    const withdrawFee = formatMoney(agg.totalWithdrawFeeUsd);
    const agentResult = formatMoney(toDecimal(bet).minus(toDecimal(win)));
    const playerNet = formatMoney(toDecimal(win).minus(toDecimal(bet)));
    const totalFee = formatMoney(
      toDecimal(winFee).plus(toDecimal(depositFee)).plus(toDecimal(withdrawFee)),
    );

    return {
      periodKey: bucket.periodKey,
      label: bucket.label,
      startKey: bucket.startKey,
      endKey: bucket.endKey,
      totalBetUsd: bet,
      totalWinUsd: win,
      agentResultUsd: agentResult,
      playerNetUsd: playerNet,
      totalWinFeeUsd: winFee,
      totalDepositUsd: deposit,
      totalDepositFeeUsd: depositFee,
      totalWithdrawUsd: withdraw,
      totalWithdrawFeeUsd: withdrawFee,
      totalFeeUsd: totalFee,
      totalBetMmk: this.settings.usdToMmk(bet, mmkPerUsd),
      totalWinMmk: this.settings.usdToMmk(win, mmkPerUsd),
      agentResultMmk: this.settings.usdToMmk(agentResult, mmkPerUsd),
      totalFeeMmk: this.settings.usdToMmk(totalFee, mmkPerUsd),
      betCount: agg.betCount,
      winCount: agg.winCount,
      depositCount: agg.depositCount,
      withdrawCount: agg.withdrawCount,
    };
  }
}
