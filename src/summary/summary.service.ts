import { Injectable } from '@nestjs/common';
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
export class SummaryService {
  constructor(private readonly prisma: PrismaService) {}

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

    await db.$executeRaw`
      INSERT INTO agent_daily_summaries (
        date_key, agent_id,
        total_bet_usd, total_win_usd, total_win_fee_usd,
        total_deposit_usd, total_deposit_fee_usd,
        total_withdraw_usd, total_withdraw_fee_usd,
        bet_count, win_count, deposit_count, withdraw_count, updated_at
      ) VALUES (
        ${dateKey}, ${agentId},
        ${bet}::decimal, ${win}::decimal, ${winFee}::decimal,
        ${deposit}::decimal, ${depositFee}::decimal,
        ${withdraw}::decimal, ${withdrawFee}::decimal,
        ${betCount}, ${winCount}, ${depositCount}, ${withdrawCount}, NOW()
      )
      ON CONFLICT (date_key, agent_id) DO UPDATE SET
        total_bet_usd = agent_daily_summaries.total_bet_usd + EXCLUDED.total_bet_usd,
        total_win_usd = agent_daily_summaries.total_win_usd + EXCLUDED.total_win_usd,
        total_win_fee_usd = agent_daily_summaries.total_win_fee_usd + EXCLUDED.total_win_fee_usd,
        total_deposit_usd = agent_daily_summaries.total_deposit_usd + EXCLUDED.total_deposit_usd,
        total_deposit_fee_usd = agent_daily_summaries.total_deposit_fee_usd + EXCLUDED.total_deposit_fee_usd,
        total_withdraw_usd = agent_daily_summaries.total_withdraw_usd + EXCLUDED.total_withdraw_usd,
        total_withdraw_fee_usd = agent_daily_summaries.total_withdraw_fee_usd + EXCLUDED.total_withdraw_fee_usd,
        bet_count = agent_daily_summaries.bet_count + EXCLUDED.bet_count,
        win_count = agent_daily_summaries.win_count + EXCLUDED.win_count,
        deposit_count = agent_daily_summaries.deposit_count + EXCLUDED.deposit_count,
        withdraw_count = agent_daily_summaries.withdraw_count + EXCLUDED.withdraw_count,
        updated_at = NOW()
    `;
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
}
