import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { yangonDateKey } from '../leaderboard/leaderboard-period';
import { formatMoney, toDecimal } from '../common/utils/money.util';

export type SummaryDelta = {
  betUsd?: string | number;
  winUsd?: string | number;
  winFeeUsd?: string | number;
  depositUsd?: string | number;
  depositFeeUsd?: string | number;
  withdrawUsd?: string | number;
  withdrawFeeUsd?: string | number;
  betCount?: number;
  winCount?: number;
  depositCount?: number;
  withdrawCount?: number;
};

type DbClient = Prisma.TransactionClient | PrismaService;

@Injectable()
export class SummaryService implements OnModuleInit {
  private readonly log = new Logger(SummaryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Auto-heal: rebuild when play exists but bet/win summary totals are missing
   * (e.g. deposits landed but win CUT never did).
   */
  async onModuleInit() {
    try {
      const [playTxs, approvedPays, totals] = await Promise.all([
        this.prisma.transaction.count({
          where: {
            status: 'completed',
            direction: { in: ['withdraw', 'deposit'] },
          },
        }),
        this.prisma.paymentRequest.count({ where: { status: 'approved' } }),
        this.prisma.agentDailySummary.aggregate({
          _sum: { betCount: true, winCount: true, depositCount: true },
        }),
      ]);
      if (playTxs === 0 && approvedPays === 0) return;

      const betC = totals._sum.betCount ?? 0;
      const winC = totals._sum.winCount ?? 0;
      const depC = totals._sum.depositCount ?? 0;
      const needsRebuild =
        (playTxs > 0 && betC + winC === 0) ||
        (approvedPays > 0 && betC + winC + depC === 0);

      if (!needsRebuild) return;

      this.log.warn(
        `Summaries out of sync (playTxs=${playTxs}, pays=${approvedPays}, betC=${betC}, winC=${winC}, depC=${depC}) — rebuilding`,
      );
      await this.rebuildFromHistory();
    } catch (e) {
      this.log.error(
        `Auto rebuild failed: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  /** Atomic UPSERT increment for one agent + Yangon day. */
  async applyDelta(
    agentId: number | null | undefined,
    delta: SummaryDelta,
    db: DbClient = this.prisma,
    dateKey = yangonDateKey(),
  ) {
    if (agentId == null || agentId <= 0) return;

    const bet = formatMoney(delta.betUsd ?? 0);
    const win = formatMoney(delta.winUsd ?? 0);
    const winFee = formatMoney(delta.winFeeUsd ?? 0);
    const deposit = formatMoney(delta.depositUsd ?? 0);
    const depositFee = formatMoney(delta.depositFeeUsd ?? 0);
    const withdraw = formatMoney(delta.withdrawUsd ?? 0);
    const withdrawFee = formatMoney(delta.withdrawFeeUsd ?? 0);
    const betCount = delta.betCount ?? 0;
    const winCount = delta.winCount ?? 0;
    const depositCount = delta.depositCount ?? 0;
    const withdrawCount = delta.withdrawCount ?? 0;

    if (
      toDecimal(bet).eq(0) &&
      toDecimal(win).eq(0) &&
      toDecimal(winFee).eq(0) &&
      toDecimal(deposit).eq(0) &&
      toDecimal(depositFee).eq(0) &&
      toDecimal(withdraw).eq(0) &&
      toDecimal(withdrawFee).eq(0) &&
      betCount === 0 &&
      winCount === 0 &&
      depositCount === 0 &&
      withdrawCount === 0
    ) {
      return;
    }

    // Prisma upsert (not raw SQL) so bet/win/fee land reliably inside RGS txns
    await db.agentDailySummary.upsert({
      where: { dateKey_agentId: { dateKey, agentId } },
      create: {
        dateKey,
        agentId,
        totalBetUsd: bet,
        totalWinUsd: win,
        totalWinFeeUsd: winFee,
        totalDepositUsd: deposit,
        totalDepositFeeUsd: depositFee,
        totalWithdrawUsd: withdraw,
        totalWithdrawFeeUsd: withdrawFee,
        betCount,
        winCount,
        depositCount,
        withdrawCount,
      },
      update: {
        totalBetUsd: { increment: bet },
        totalWinUsd: { increment: win },
        totalWinFeeUsd: { increment: winFee },
        totalDepositUsd: { increment: deposit },
        totalDepositFeeUsd: { increment: depositFee },
        totalWithdrawUsd: { increment: withdraw },
        totalWithdrawFeeUsd: { increment: withdrawFee },
        betCount: { increment: betCount },
        winCount: { increment: winCount },
        depositCount: { increment: depositCount },
        withdrawCount: { increment: withdrawCount },
      },
    });
  }

  async recordBet(
    agentId: number | null | undefined,
    amountUsd: string,
    db?: DbClient,
  ) {
    await this.applyDelta(
      agentId,
      { betUsd: amountUsd, betCount: 1 },
      db ?? this.prisma,
    );
  }

  async recordWin(
    agentId: number | null | undefined,
    grossWinUsd: string,
    feeUsd: string,
    db?: DbClient,
  ) {
    await this.applyDelta(
      agentId,
      {
        winUsd: grossWinUsd,
        winFeeUsd: feeUsd,
        winCount: 1,
      },
      db ?? this.prisma,
    );
  }

  async recordDeposit(
    agentId: number | null | undefined,
    grossUsd: string,
    feeUsd: string,
    db?: DbClient,
  ) {
    await this.applyDelta(
      agentId,
      {
        depositUsd: grossUsd,
        depositFeeUsd: feeUsd,
        depositCount: 1,
      },
      db ?? this.prisma,
    );
  }

  async recordWithdraw(
    agentId: number | null | undefined,
    grossUsd: string,
    feeUsd: string,
    db?: DbClient,
  ) {
    await this.applyDelta(
      agentId,
      {
        withdrawUsd: grossUsd,
        withdrawFeeUsd: feeUsd,
        withdrawCount: 1,
      },
      db ?? this.prisma,
    );
  }

  /** Reverse a prior bet/win/deposit/withdraw delta (rollback). */
  async reverseDelta(
    agentId: number | null | undefined,
    delta: SummaryDelta,
    db?: DbClient,
    dateKey?: string,
  ) {
    const neg: SummaryDelta = {
      betUsd: delta.betUsd != null ? formatMoney(toDecimal(delta.betUsd).neg()) : undefined,
      winUsd: delta.winUsd != null ? formatMoney(toDecimal(delta.winUsd).neg()) : undefined,
      winFeeUsd:
        delta.winFeeUsd != null
          ? formatMoney(toDecimal(delta.winFeeUsd).neg())
          : undefined,
      depositUsd:
        delta.depositUsd != null
          ? formatMoney(toDecimal(delta.depositUsd).neg())
          : undefined,
      depositFeeUsd:
        delta.depositFeeUsd != null
          ? formatMoney(toDecimal(delta.depositFeeUsd).neg())
          : undefined,
      withdrawUsd:
        delta.withdrawUsd != null
          ? formatMoney(toDecimal(delta.withdrawUsd).neg())
          : undefined,
      withdrawFeeUsd:
        delta.withdrawFeeUsd != null
          ? formatMoney(toDecimal(delta.withdrawFeeUsd).neg())
          : undefined,
      betCount: delta.betCount != null ? -delta.betCount : undefined,
      winCount: delta.winCount != null ? -delta.winCount : undefined,
      depositCount:
        delta.depositCount != null ? -delta.depositCount : undefined,
      withdrawCount:
        delta.withdrawCount != null ? -delta.withdrawCount : undefined,
    };
    await this.applyDelta(agentId, neg, db ?? this.prisma, dateKey ?? yangonDateKey());
  }

  /**
   * Rebuild agent_daily_summaries from ledger:
   * bets/wins/CUT (transactions) + approved player deposits/withdraws.
   */
  async rebuildFromHistory(): Promise<{
    ok: true;
    days: number;
    bets: number;
    wins: number;
    deposits: number;
    withdraws: number;
  }> {
    this.log.log('Rebuilding agent_daily_summaries from history…');

    await this.prisma.$executeRaw`DELETE FROM agent_daily_summaries`;

    // Bets (RGS withdraw)
    const bets = await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_bet_usd, bet_count, updated_at
      )
      SELECT
        to_char((t.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        p.agent_id,
        COALESCE(SUM(t.amount), 0),
        COUNT(*)::int,
        NOW()
      FROM transactions t
      INNER JOIN players p ON p.id = t.player_id
      WHERE t.direction = 'withdraw'
        AND t.status = 'completed'
        AND p.agent_id IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_bet_usd = EXCLUDED.total_bet_usd,
        bet_count = EXCLUDED.bet_count,
        updated_at = NOW()
    `;

    // Wins + CUT (RGS deposit / fee_usd)
    const wins = await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_win_usd, total_win_fee_usd, win_count, updated_at
      )
      SELECT
        to_char((t.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        p.agent_id,
        COALESCE(SUM(t.amount), 0),
        COALESCE(SUM(t.fee_usd), 0),
        COUNT(*)::int,
        NOW()
      FROM transactions t
      INNER JOIN players p ON p.id = t.player_id
      WHERE t.direction = 'deposit'
        AND t.status = 'completed'
        AND p.agent_id IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_win_usd = EXCLUDED.total_win_usd,
        total_win_fee_usd = EXCLUDED.total_win_fee_usd,
        win_count = EXCLUDED.win_count,
        updated_at = NOW()
    `;

    // Player payment deposits (wallet top-ups)
    const deposits = await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_deposit_usd, total_deposit_fee_usd, deposit_count, updated_at
      )
      SELECT
        to_char((COALESCE(pr.reviewed_at, pr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        COALESCE(pr.agent_id, p.agent_id),
        COALESCE(SUM(pr.amount_usd), 0),
        COALESCE(SUM(pr.fee_usd), 0),
        COUNT(*)::int,
        NOW()
      FROM payment_requests pr
      INNER JOIN players p ON p.id = pr.player_id
      WHERE pr.type = 'deposit'
        AND pr.status = 'approved'
        AND COALESCE(pr.agent_id, p.agent_id) IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_deposit_usd = EXCLUDED.total_deposit_usd,
        total_deposit_fee_usd = EXCLUDED.total_deposit_fee_usd,
        deposit_count = EXCLUDED.deposit_count,
        updated_at = NOW()
    `;

    // Player payment withdraws
    const withdraws = await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_withdraw_usd, total_withdraw_fee_usd, withdraw_count, updated_at
      )
      SELECT
        to_char((COALESCE(pr.reviewed_at, pr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        COALESCE(pr.agent_id, p.agent_id),
        COALESCE(SUM(pr.amount_usd), 0),
        COALESCE(SUM(pr.fee_usd), 0),
        COUNT(*)::int,
        NOW()
      FROM payment_requests pr
      INNER JOIN players p ON p.id = pr.player_id
      WHERE pr.type = 'withdraw'
        AND pr.status = 'approved'
        AND COALESCE(pr.agent_id, p.agent_id) IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_withdraw_usd = EXCLUDED.total_withdraw_usd,
        total_withdraw_fee_usd = EXCLUDED.total_withdraw_fee_usd,
        withdraw_count = EXCLUDED.withdraw_count,
        updated_at = NOW()
    `;

    // Agent-panel player payments (sub → master approved)
    await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_deposit_usd, total_deposit_fee_usd, deposit_count, updated_at
      )
      SELECT
        to_char((COALESCE(apr.reviewed_at, apr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        COALESCE(p.agent_id, apr.requester_id),
        COALESCE(SUM(apr.amount_usd), 0),
        COALESCE(SUM(apr.fee_usd), 0),
        COUNT(*)::int,
        NOW()
      FROM agent_payment_requests apr
      INNER JOIN players p ON p.id = apr.player_id
      WHERE apr.type = 'deposit'
        AND apr.status = 'approved'
        AND COALESCE(p.agent_id, apr.requester_id) IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_deposit_usd = agent_daily_summaries.total_deposit_usd + EXCLUDED.total_deposit_usd,
        total_deposit_fee_usd = agent_daily_summaries.total_deposit_fee_usd + EXCLUDED.total_deposit_fee_usd,
        deposit_count = agent_daily_summaries.deposit_count + EXCLUDED.deposit_count,
        updated_at = NOW()
    `;

    await this.prisma.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id, total_withdraw_usd, total_withdraw_fee_usd, withdraw_count, updated_at
      )
      SELECT
        to_char((COALESCE(apr.reviewed_at, apr.updated_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Yangon', 'YYYY-MM-DD'),
        COALESCE(p.agent_id, apr.requester_id),
        COALESCE(SUM(apr.amount_usd), 0),
        COALESCE(SUM(apr.fee_usd), 0),
        COUNT(*)::int,
        NOW()
      FROM agent_payment_requests apr
      INNER JOIN players p ON p.id = apr.player_id
      WHERE apr.type = 'withdraw'
        AND apr.status = 'approved'
        AND COALESCE(p.agent_id, apr.requester_id) IS NOT NULL
      GROUP BY 1, 2
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_withdraw_usd = agent_daily_summaries.total_withdraw_usd + EXCLUDED.total_withdraw_usd,
        total_withdraw_fee_usd = agent_daily_summaries.total_withdraw_fee_usd + EXCLUDED.total_withdraw_fee_usd,
        withdraw_count = agent_daily_summaries.withdraw_count + EXCLUDED.withdraw_count,
        updated_at = NOW()
    `;

    const days = await this.prisma.agentDailySummary.count();
    this.log.log(
      `Rebuild done: ${days} day-rows (bets=${bets}, wins=${wins}, deposits=${deposits}, withdraws=${withdraws})`,
    );

    return {
      ok: true,
      days,
      bets: Number(bets),
      wins: Number(wins),
      deposits: Number(deposits),
      withdraws: Number(withdraws),
    };
  }
}
