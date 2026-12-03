import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AgentScopeService } from '../agent/agent-scope.service';
import { PushService } from '../push/push.service';

const BATCH_SIZE = 500;

@Injectable()
export class AnnouncementWorkerService implements OnModuleInit {
  private readonly log = new Logger(AnnouncementWorkerService.name);
  private readonly running = new Set<number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentScope: AgentScopeService,
    private readonly push: PushService,
  ) {}

  async onModuleInit() {
    try {
      const pending = await this.prisma.announcement.findMany({
        where: { status: { in: ['queued', 'sending'] } },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 50,
      });
      for (const row of pending) {
        this.enqueue(row.id);
      }
    } catch (e) {
      this.log.warn(
        `Resume pending announcements skipped: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  enqueue(announcementId: number) {
    if (this.running.has(announcementId)) return;
    this.running.add(announcementId);
    void this.run(announcementId).finally(() => {
      this.running.delete(announcementId);
    });
  }

  private async playerFilter(
    audienceType: string,
    targetAgentId: number | null,
  ): Promise<Prisma.PlayerWhereInput> {
    const base: Prisma.PlayerWhereInput = { isBlocked: false };
    if (audienceType === 'all' || !targetAgentId) return base;
    if (audienceType === 'sub') {
      return { ...base, agentId: targetAgentId };
    }
    // master — whole tree
    const agentIds = await this.agentScope.agentIdsInTree(targetAgentId);
    return { ...base, agentId: { in: agentIds } };
  }

  private async run(announcementId: number) {
    try {
      const ann = await this.prisma.announcement.findUnique({
        where: { id: announcementId },
        select: {
          id: true,
          name: true,
          description: true,
          audienceType: true,
          targetAgentId: true,
        },
      });
      if (!ann) return;

      const audienceWhere = await this.playerFilter(
        ann.audienceType,
        ann.targetAgentId,
      );

      const totalTargets = await this.prisma.player.count({
        where: audienceWhere,
      });

      await this.prisma.announcement.update({
        where: { id: announcementId },
        data: {
          status: 'sending',
          totalTargets,
          lastError: null,
        },
      });

      for (;;) {
        const row = await this.prisma.announcement.findUnique({
          where: { id: announcementId },
          select: { id: true, status: true, cursorPlayerId: true },
        });
        if (!row || row.status === 'failed') return;

        const players = await this.prisma.player.findMany({
          where: {
            ...audienceWhere,
            id: { gt: row.cursorPlayerId },
          },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: BATCH_SIZE,
        });

        if (players.length === 0) break;

        await this.prisma.announcementDelivery.createMany({
          data: players.map((p) => ({
            announcementId,
            playerId: p.id,
          })),
          skipDuplicates: true,
        });

        const lastId = players[players.length - 1]!.id;
        const deliveredCount = await this.prisma.announcementDelivery.count({
          where: { announcementId },
        });

        await this.prisma.announcement.update({
          where: { id: announcementId },
          data: {
            cursorPlayerId: lastId,
            deliveredCount,
          },
        });

        // Device push for this delivered batch (announcements only).
        // Cursor already advanced, so a crash here never double-pushes.
        void this.push.sendToPlayers(
          players.map((p) => p.id),
          {
            title: ann.name,
            body:
              ann.description.length > 180
                ? `${ann.description.slice(0, 177)}...`
                : ann.description,
            data: { type: 'announcement', announcementId },
          },
        );
      }

      const deliveredCount = await this.prisma.announcementDelivery.count({
        where: { announcementId },
      });

      await this.prisma.announcement.update({
        where: { id: announcementId },
        data: {
          status: 'done',
          deliveredCount,
          sentAt: new Date(),
          lastError: null,
        },
      });

      this.log.log(
        `Announcement #${announcementId} done · delivered=${deliveredCount}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log.error(`Announcement #${announcementId} failed: ${msg}`);
      try {
        await this.prisma.announcement.update({
          where: { id: announcementId },
          data: {
            status: 'failed',
            lastError: msg.slice(0, 255),
          },
        });
      } catch {
        // ignore secondary failure
      }
    }
  }
}
