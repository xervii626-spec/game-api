import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import {
  LeaderboardPeriod,
  assertDateKey,
  currentPeriodKeys,
  inclusiveDaySpan,
  resolvePeriodKey,
} from './leaderboard-period';
import { formatMoney, toDecimal } from '../common/utils/money.util';

export type LeaderboardMetric = 'win' | 'bet' | 'net' | 'biggest';

/** Cap custom calendar span so range scans stay bounded. */
const MAX_RANGE_DAYS = 92;

type AggRow = {
  playerId: number;
  username: string;
  nickname: string;
  totalWinUsd: Prisma.Decimal;
  totalBetUsd: Prisma.Decimal;
  netUsd: Prisma.Decimal;
  biggestWinUsd: Prisma.Decimal;
};

@Injectable()
export class LeaderboardService {
  private readonly log = new Logger(LeaderboardService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** After successful RGS bet. Never throw into RGS path. */
  async onBet(playerId: number, amountUsd: string | number): Promise<void> {
    await this.bump(playerId, amountUsd, 'bet');
  }

  /** After successful RGS win (real money). Never throw into RGS path. */
  async onWin(playerId: number, amountUsd: string | number): Promise<void> {
    await this.bump(playerId, amountUsd, 'win');
  }

  private async bump(
    playerId: number,
    amountUsd: string | number,
    kind: 'bet' | 'win',
  ) {
    try {
      const amt = toDecimal(amountUsd);
      if (amt.lte(0)) return;
      const amount = formatMoney(amt);

      const player = await this.prisma.player.findUnique({
        where: { id: playerId },
        select: {
          id: true,
          username: true,
          nickname: true,
          agentId: true,
        },
      });
      if (!player) return;

      for (const { period, periodKey } of currentPeriodKeys()) {
        if (kind === 'bet') {
          await this.prisma.$executeRaw`
            INSERT INTO leaderboard_stats (
              player_id, agent_id, period, period_key,
              total_win_usd, total_bet_usd, net_usd, biggest_win_usd,
              username, nickname, updated_at, created_at
            ) VALUES (
              ${player.id}, ${player.agentId}, ${period}, ${periodKey},
              0, ${amount}::decimal, ${`-${amount}`}::decimal, 0,
              ${player.username}, ${player.nickname}, NOW(), NOW()
            )
            ON CONFLICT (player_id, period, period_key)
            DO UPDATE SET
              total_bet_usd = leaderboard_stats.total_bet_usd + EXCLUDED.total_bet_usd,
              net_usd = leaderboard_stats.total_win_usd - (leaderboard_stats.total_bet_usd + EXCLUDED.total_bet_usd),
              agent_id = COALESCE(EXCLUDED.agent_id, leaderboard_stats.agent_id),
              username = EXCLUDED.username,
              nickname = EXCLUDED.nickname,
              updated_at = NOW()
          `;
        } else {
          await this.prisma.$executeRaw`
            INSERT INTO leaderboard_stats (
              player_id, agent_id, period, period_key,
              total_win_usd, total_bet_usd, net_usd, biggest_win_usd,
              username, nickname, updated_at, created_at
            ) VALUES (
              ${player.id}, ${player.agentId}, ${period}, ${periodKey},
              ${amount}::decimal, 0, ${amount}::decimal, ${amount}::decimal,
              ${player.username}, ${player.nickname}, NOW(), NOW()
            )
            ON CONFLICT (player_id, period, period_key)
            DO UPDATE SET
              total_win_usd = leaderboard_stats.total_win_usd + EXCLUDED.total_win_usd,
              net_usd = (leaderboard_stats.total_win_usd + EXCLUDED.total_win_usd) - leaderboard_stats.total_bet_usd,
              biggest_win_usd = GREATEST(leaderboard_stats.biggest_win_usd, EXCLUDED.biggest_win_usd),
              agent_id = COALESCE(EXCLUDED.agent_id, leaderboard_stats.agent_id),
              username = EXCLUDED.username,
              nickname = EXCLUDED.nickname,
              updated_at = NOW()
          `;
        }
      }
    } catch (e) {
      this.log.warn(
        `Leaderboard bump failed (${kind}) player=${playerId}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  async list(params: {
    metric: LeaderboardMetric;
    period?: LeaderboardPeriod;
    /** Yangon YYYY-MM-DD — enables custom range (day rollups aggregated). */
    startDate?: string | null;
    /** Yangon YYYY-MM-DD — omit = same as start (one day). */
    endDate?: string | null;
    limit?: number;
    agentIds?: number[] | null;
    maskNames?: boolean;
  }) {
    const metric = params.metric;
    if (!['win', 'bet', 'net', 'biggest'].includes(metric)) {
      throw new BadRequestException('Invalid metric');
    }

    const take = Math.min(Math.max(params.limit ?? 50, 1), 100);
    const mmkPerUsd = await this.settings.getMmkPerUsd();

    const startRaw = params.startDate?.trim() || null;
    if (startRaw) {
      return this.listDateRange({
        metric,
        startDate: startRaw,
        endDate: params.endDate?.trim() || null,
        take,
        mmkPerUsd,
        agentIds: params.agentIds,
        maskNames: params.maskNames,
      });
    }

    const period = params.period ?? 'day';
    if (!['day', 'week', 'all'].includes(period)) {
      throw new BadRequestException('Invalid period');
    }

    const periodKey = resolvePeriodKey(period);
    const orderField =
      metric === 'win'
        ? 'totalWinUsd'
        : metric === 'bet'
          ? 'totalBetUsd'
          : metric === 'net'
            ? 'netUsd'
            : 'biggestWinUsd';

    const where: Prisma.LeaderboardStatWhereInput = {
      period,
      periodKey,
      ...(params.agentIds ? { agentId: { in: params.agentIds } } : {}),
    };

    const rows = await this.prisma.leaderboardStat.findMany({
      where,
      orderBy: { [orderField]: 'desc' },
      take,
    });

    return {
      metric,
      period,
      periodKey,
      startDate: null as string | null,
      endDate: null as string | null,
      timezone: 'Asia/Yangon',
      mmkPerUsd,
      items: rows.map((r, idx) =>
        this.toItem(
          {
            playerId: r.playerId,
            username: r.username,
            nickname: r.nickname,
            totalWinUsd: r.totalWinUsd,
            totalBetUsd: r.totalBetUsd,
            netUsd: r.netUsd,
            biggestWinUsd: r.biggestWinUsd,
          },
          idx,
          metric,
          mmkPerUsd,
          params.maskNames,
        ),
      ),
    };
  }

  /**
   * One SQL: SUM day rollups between start..end (inclusive).
   * No end → single day. No per-player loops / N+1.
   */
  private async listDateRange(params: {
    metric: LeaderboardMetric;
    startDate: string;
    endDate: string | null;
    take: number;
    mmkPerUsd: string;
    agentIds?: number[] | null;
    maskNames?: boolean;
  }) {
    let start: string;
    let end: string;
    try {
      start = assertDateKey(params.startDate, 'startDate');
      end = assertDateKey(params.endDate || params.startDate, 'endDate');
    } catch (e) {
      throw new BadRequestException(
        e instanceof Error ? e.message : 'Invalid date',
      );
    }
    if (end < start) {
      throw new BadRequestException('endDate must be on or after startDate');
    }
    const span = inclusiveDaySpan(start, end);
    if (span > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `Date range max is ${MAX_RANGE_DAYS} days`,
      );
    }

    const orderSql =
      params.metric === 'win'
        ? Prisma.raw('total_win_usd')
        : params.metric === 'bet'
          ? Prisma.raw('total_bet_usd')
          : params.metric === 'net'
            ? Prisma.raw('net_usd')
            : Prisma.raw('biggest_win_usd');

    const agentIds = params.agentIds?.filter((id) => id > 0) ?? null;
    const agentFilter =
      agentIds && agentIds.length > 0
        ? Prisma.sql`AND agent_id IN (${Prisma.join(agentIds)})`
        : Prisma.empty;

    const rows = await this.prisma.$queryRaw<AggRow[]>`
      SELECT
        player_id AS "playerId",
        MAX(username) AS username,
        MAX(nickname) AS nickname,
        SUM(total_win_usd) AS "totalWinUsd",
        SUM(total_bet_usd) AS "totalBetUsd",
        SUM(total_win_usd) - SUM(total_bet_usd) AS "netUsd",
        MAX(biggest_win_usd) AS "biggestWinUsd"
      FROM leaderboard_stats
      WHERE period = 'day'
        AND period_key >= ${start}
        AND period_key <= ${end}
        ${agentFilter}
      GROUP BY player_id
      ORDER BY ${orderSql} DESC
      LIMIT ${params.take}
    `;

    const periodKey = start === end ? start : `${start}..${end}`;

    return {
      metric: params.metric,
      period: 'custom' as const,
      periodKey,
      startDate: start,
      endDate: end,
      timezone: 'Asia/Yangon',
      mmkPerUsd: params.mmkPerUsd,
      items: rows.map((r, idx) =>
        this.toItem(r, idx, params.metric, params.mmkPerUsd, params.maskNames),
      ),
    };
  }

  private toItem(
    r: AggRow,
    idx: number,
    metric: LeaderboardMetric,
    mmkPerUsd: string,
    maskNames?: boolean,
  ) {
    const valueUsd =
      metric === 'win'
        ? r.totalWinUsd.toString()
        : metric === 'bet'
          ? r.totalBetUsd.toString()
          : metric === 'net'
            ? r.netUsd.toString()
            : r.biggestWinUsd.toString();
    return {
      rank: idx + 1,
      playerId: maskNames ? undefined : r.playerId,
      displayName: maskNames
        ? this.maskName(r.nickname || r.username)
        : r.nickname || r.username,
      username: maskNames ? undefined : r.username,
      valueUsd: formatMoney(valueUsd),
      valueMmk: this.settings.usdToMmk(valueUsd, mmkPerUsd),
      totalWinUsd: formatMoney(r.totalWinUsd.toString()),
      totalBetUsd: formatMoney(r.totalBetUsd.toString()),
      netUsd: formatMoney(r.netUsd.toString()),
      biggestWinUsd: formatMoney(r.biggestWinUsd.toString()),
    };
  }

  private maskName(name: string): string {
    const s = (name || 'Player').trim();
    if (s.length <= 2) return `${s}*`;
    return `${s.slice(0, 2)}***${s.slice(-1)}`;
  }
}
