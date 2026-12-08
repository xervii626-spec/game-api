import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Observable, Subject } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { AdminEventsService } from '../admin-events/admin-events.service';
import { AgentEventsService } from '../agent/agent-events.service';
import { PlayerEventsService } from '../player-events/player-events.service';
import { GamesService } from '../games/games.service';
import { formatMoney, toDecimal } from '../common/utils/money.util';
import { parsePagination } from '../common/utils/pagination.util';

export type BigWinPublicItem = {
  id: number;
  displayName: string;
  amountMmk: string;
  gameId: number | null;
  gameName: string | null;
  createdAt: string;
};

@Injectable()
export class BigWinService {
  private readonly log = new Logger(BigWinService.name);
  private readonly subject = new Subject<BigWinPublicItem>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly adminEvents: AdminEventsService,
    private readonly agentEvents: AgentEventsService,
    private readonly playerEvents: PlayerEventsService,
    private readonly games: GamesService,
  ) {}

  /**
   * After a successful RGS win (deposit). Never throw into RGS path.
   * Optional `player` skips a second DB lookup when wallet already has it.
   */
  async maybeRecordWin(params: {
    playerId: number;
    amountUsd: string | number;
    gameId?: number | null;
    player?: {
      id: number;
      username: string;
      nickname: string;
      agentId: number | null;
    } | null;
  }): Promise<void> {
    try {
      const amountUsdDec = toDecimal(params.amountUsd);
      if (amountUsdDec.lte(0)) return;
      const amountUsd = formatMoney(amountUsdDec);

      // Cached rate + min threshold — most wins exit here.
      const rate = await this.settings.getMmkPerUsd();
      const amountMmk = toDecimal(this.settings.usdToMmk(amountUsd, rate));
      const threshold = toDecimal(await this.settings.getBigWinThresholdMmk());
      if (amountMmk.lt(threshold)) return;

      const matched =
        (await this.settings.matchBigWinThresholdMmk(amountMmk.toFixed(2))) ??
        threshold.toFixed(2);

      const player =
        params.player && params.player.id === params.playerId
          ? params.player
          : await this.prisma.player.findUnique({
              where: { id: params.playerId },
              select: {
                id: true,
                username: true,
                nickname: true,
                agentId: true,
              },
            });
      if (!player) return;

      const gameId = params.gameId ?? null;
      // Cache-only on hot path — never wait on cold CMS.
      const gameName =
        gameId != null ? this.games.peekCachedGameName(gameId) : null;

      const row = await this.prisma.bigWinEvent.create({
        data: {
          playerId: player.id,
          agentId: player.agentId,
          gameId,
          gameName,
          amountUsd: new Prisma.Decimal(amountUsd),
          amountMmk: new Prisma.Decimal(amountMmk.toFixed(2)),
          rateUsed: new Prisma.Decimal(rate),
          username: player.username,
          nickname: player.nickname,
        },
      });

      // If CMS was cold/failed, keep trying in background (non-blocking).
      if (gameId != null && !gameName) {
        void this.backfillGameName(row.id, gameId);
      }

      const item = this.toPublic(row);
      this.subject.next(item);

      const payload = {
        id: row.id,
        playerId: player.id,
        username: player.username,
        nickname: player.nickname,
        amountMmk: amountMmk.toFixed(2),
        thresholdMmk: matched,
        agentId: player.agentId,
        gameId: row.gameId,
        gameName: row.gameName,
      };

      this.adminEvents.emitBigWin(payload);

      this.playerEvents.emitBigWin(player.id, {
        id: payload.id,
        amountMmk: payload.amountMmk,
        thresholdMmk: payload.thresholdMmk,
        gameId: payload.gameId,
        gameName: payload.gameName,
      });

      if (player.agentId) {
        const audience = await this.resolveAgentAudience(player.agentId);
        this.agentEvents.emitBigWin(audience, {
          id: payload.id,
          playerId: payload.playerId,
          username: payload.username,
          nickname: payload.nickname,
          amountMmk: payload.amountMmk,
          thresholdMmk: payload.thresholdMmk,
          gameId: payload.gameId,
          gameName: payload.gameName,
        });
      }
    } catch (e) {
      this.log.warn(
        `Big win record failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  private async backfillGameName(eventId: number, gameId: number) {
    try {
      const name = await this.games.resolveGameName(gameId);
      if (!name) return;
      await this.prisma.bigWinEvent.update({
        where: { id: eventId },
        data: { gameName: name },
      });
    } catch (e) {
      this.log.warn(
        `gameName backfill #${eventId} failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Owning agent + master parent (if sub). */
  private async resolveAgentAudience(agentId: number): Promise<number[]> {
    const agent = await this.prisma.adminUser.findUnique({
      where: { id: agentId },
      select: { id: true, parentId: true },
    });
    if (!agent) return [agentId];
    const ids = [agent.id];
    if (agent.parentId) ids.push(agent.parentId);
    return ids;
  }

  async listRecent(limit = 20) {
    const take = Math.min(Math.max(limit, 1), 50);
    const rows = await this.prisma.bigWinEvent.findMany({
      orderBy: { id: 'desc' },
      take,
    });
    const enriched = await this.withGameNames(rows);
    const threshold = await this.settings.getBigWinThresholdMmk();
    return {
      thresholdMmk: threshold,
      items: enriched.map((r) => this.toPublic(r)),
    };
  }

  async listForPlayer(
    playerId: number,
    params: { page?: number | string; limit?: number | string } = {},
  ) {
    const { page, limit: take, skip } = parsePagination(params, {
      limit: 20,
      maxLimit: 50,
    });
    const where = { playerId };
    const [rows, total] = await Promise.all([
      this.prisma.bigWinEvent.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take,
      }),
      this.prisma.bigWinEvent.count({ where }),
    ]);
    const enriched = await this.withGameNames(rows);
    return {
      page,
      limit: take,
      total,
      items: enriched.map((r) => this.serializeEvent(r)),
    };
  }

  async getForPlayer(playerId: number, id: number) {
    const row = await this.prisma.bigWinEvent.findFirst({
      where: { id, playerId },
    });
    if (!row) return null;
    const [enriched] = await this.withGameNames([row]);
    return this.serializeEvent(enriched);
  }

  async listForAgentIds(
    agentIds: number[],
    params: { page?: number | string; limit?: number | string } = {},
  ) {
    const { page, limit: take, skip } = parsePagination(params, {
      limit: 30,
      maxLimit: 100,
    });
    const [rows, total] = await Promise.all([
      this.prisma.bigWinEvent.findMany({
        where: { agentId: { in: agentIds } },
        orderBy: { id: 'desc' },
        skip,
        take,
      }),
      this.prisma.bigWinEvent.count({
        where: { agentId: { in: agentIds } },
      }),
    ]);
    const enriched = await this.withGameNames(rows);
    return {
      page,
      limit: take,
      total,
      items: enriched.map((r) => this.serializeEvent(r)),
    };
  }

  async listAdmin(params: { page?: number | string; limit?: number | string } = {}) {
    const { page, limit, skip } = parsePagination(params, { maxLimit: 100 });
    const [rows, total] = await Promise.all([
      this.prisma.bigWinEvent.findMany({
        orderBy: { id: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.bigWinEvent.count(),
    ]);

    const enriched = await this.withGameNames(rows);

    const agentIds = [
      ...new Set(
        enriched
          .map((r) => r.agentId)
          .filter((id): id is number => id != null),
      ),
    ];
    const agents =
      agentIds.length === 0
        ? []
        : await this.prisma.adminUser.findMany({
            where: { id: { in: agentIds } },
            select: {
              id: true,
              username: true,
              displayName: true,
              role: true,
            },
          });
    const agentMap = new Map(agents.map((a) => [a.id, a]));

    return {
      page,
      limit,
      total,
      items: enriched.map((r) => {
        const agent = r.agentId != null ? agentMap.get(r.agentId) : null;
        return {
          ...this.serializeEvent(r),
          agentId: r.agentId,
          agentUsername: agent?.username ?? null,
          agentDisplayName: agent?.displayName ?? null,
          agentRole: agent?.role ?? null,
        };
      }),
    };
  }

  /**
   * Fill missing gameName from CMS (and persist) for older rows.
   */
  private async withGameNames<
    T extends {
      id: number;
      gameId: number | null;
      gameName: string | null;
    },
  >(rows: T[]): Promise<T[]> {
    const missingIds = [
      ...new Set(
        rows
          .filter((r) => r.gameId != null && !r.gameName)
          .map((r) => r.gameId as number),
      ),
    ];
    if (missingIds.length === 0) return rows;

    const resolved = new Map<number, string | null>();
    await Promise.all(
      missingIds.map(async (id) => {
        resolved.set(id, await this.games.resolveGameName(id));
      }),
    );

    const updates: Promise<unknown>[] = [];
    const out = rows.map((r) => {
      if (r.gameName || r.gameId == null) return r;
      const name = resolved.get(r.gameId) ?? null;
      if (name) {
        updates.push(
          this.prisma.bigWinEvent.update({
            where: { id: r.id },
            data: { gameName: name },
          }),
        );
        return { ...r, gameName: name };
      }
      return r;
    });
    if (updates.length) {
      void Promise.all(updates).catch((e) =>
        this.log.warn(
          `gameName backfill failed: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    }
    return out;
  }

  private serializeEvent(r: {
    id: number;
    playerId: number;
    username: string;
    nickname: string;
    amountUsd: Prisma.Decimal;
    amountMmk: Prisma.Decimal;
    rateUsed: Prisma.Decimal;
    gameId: number | null;
    gameName: string | null;
    agentId: number | null;
    createdAt: Date;
  }) {
    const gameLabel =
      r.gameName ||
      (r.gameId != null ? `Game #${r.gameId}` : null);
    return {
      id: r.id,
      playerId: r.playerId,
      username: r.username,
      nickname: r.nickname,
      amountUsd: r.amountUsd.toString(),
      amountMmk: r.amountMmk.toString(),
      rateUsed: r.rateUsed.toString(),
      gameId: r.gameId,
      gameName: r.gameName,
      gameLabel,
      agentId: r.agentId,
      createdAt: r.createdAt.toISOString(),
    };
  }

  stream(): Observable<MessageEvent> {
    return this.subject.asObservable().pipe(
      filter(Boolean),
      map((payload) => ({ data: payload }) as MessageEvent),
    );
  }

  private toPublic(row: {
    id: number;
    username: string;
    nickname: string;
    amountMmk: Prisma.Decimal | string;
    gameId: number | null;
    gameName?: string | null;
    createdAt: Date;
  }): BigWinPublicItem {
    return {
      id: row.id,
      displayName: this.maskName(row.nickname || row.username),
      amountMmk: row.amountMmk.toString(),
      gameId: row.gameId,
      gameName: row.gameName ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private maskName(name: string): string {
    const s = (name || 'Player').trim();
    if (s.length <= 2) return `${s}*`;
    return `${s.slice(0, 2)}***${s.slice(-1)}`;
  }
}
