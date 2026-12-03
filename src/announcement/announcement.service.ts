import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AnnouncementWorkerService } from './announcement-worker.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { parsePagination } from '../common/utils/pagination.util';

@Injectable()
export class AnnouncementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly worker: AnnouncementWorkerService,
  ) {}

  async create(dto: CreateAnnouncementDto, adminId?: number) {
    const name = dto.name.trim();
    const description = dto.description.trim();
    if (!name || !description) {
      throw new BadRequestException('Name and description are required');
    }

    const audienceType = dto.audienceType ?? 'all';
    let targetAgentId: number | null = null;
    let targetAgentName: string | null = null;

    if (audienceType === 'all') {
      targetAgentId = null;
    } else {
      if (!dto.targetAgentId) {
        throw new BadRequestException('Select a master or sub agent');
      }
      const agent = await this.prisma.adminUser.findFirst({
        where: {
          id: dto.targetAgentId,
          role: audienceType === 'master' ? 'master_agent' : 'sub_agent',
          isActive: true,
        },
        select: {
          id: true,
          username: true,
          displayName: true,
          role: true,
        },
      });
      if (!agent) {
        throw new BadRequestException(
          audienceType === 'master'
            ? 'Master agent not found'
            : 'Sub agent not found',
        );
      }
      targetAgentId = agent.id;
      targetAgentName = agent.displayName?.trim() || agent.username;
    }

    const row = await this.prisma.announcement.create({
      data: {
        name,
        description,
        status: 'queued',
        audienceType,
        targetAgentId,
        createdByAdminId: adminId ?? null,
      },
    });

    this.worker.enqueue(row.id);
    return this.serializeAdmin(row, targetAgentName);
  }

  async listAdmin(params: {
    audienceType?: string;
    page?: number | string;
    limit?: number | string;
  } = {}) {
    const { page, limit, skip } = parsePagination(params);
    const where: Prisma.AnnouncementWhereInput = {};
    if (
      params.audienceType === 'all' ||
      params.audienceType === 'master' ||
      params.audienceType === 'sub'
    ) {
      where.audienceType = params.audienceType;
    }

    const [rows, total] = await Promise.all([
      this.prisma.announcement.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.announcement.count({ where }),
    ]);

    // Batch agent names — one query, not N+1 per row
    const agentIds = [
      ...new Set(
        rows
          .map((r) => r.targetAgentId)
          .filter((id): id is number => id != null),
      ),
    ];
    const agents =
      agentIds.length === 0
        ? []
        : await this.prisma.adminUser.findMany({
            where: { id: { in: agentIds } },
            select: { id: true, username: true, displayName: true },
          });
    const nameById = new Map(
      agents.map((a) => [a.id, a.displayName?.trim() || a.username]),
    );

    return {
      page,
      limit,
      total,
      items: rows.map((r) =>
        this.serializeAdmin(
          r,
          r.targetAgentId != null
            ? (nameById.get(r.targetAgentId) ?? null)
            : null,
        ),
      ),
    };
  }

  async getAdmin(id: number) {
    const row = await this.prisma.announcement.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('Announcement not found');
    let targetAgentName: string | null = null;
    if (row.targetAgentId) {
      const agent = await this.prisma.adminUser.findUnique({
        where: { id: row.targetAgentId },
        select: { username: true, displayName: true },
      });
      targetAgentName = agent
        ? agent.displayName?.trim() || agent.username
        : null;
    }
    return this.serializeAdmin(row, targetAgentName);
  }

  /** Player inbox — single query with announcement join (no N+1). */
  async listInbox(playerId: number, limit = 20) {
    const take = Math.min(Math.max(limit, 1), 50);
    const rows = await this.prisma.announcementDelivery.findMany({
      where: { playerId },
      orderBy: { createdAt: 'desc' },
      take,
      include: {
        announcement: {
          select: {
            id: true,
            name: true,
            description: true,
            createdAt: true,
            sentAt: true,
          },
        },
      },
    });

    const unreadCount = await this.prisma.announcementDelivery.count({
      where: { playerId, readAt: null },
    });

    return {
      unreadCount,
      items: rows.map((r) => ({
        id: r.id,
        announcementId: r.announcementId,
        name: r.announcement.name,
        description: r.announcement.description,
        readAt: r.readAt,
        createdAt: r.createdAt,
        sentAt: r.announcement.sentAt,
      })),
    };
  }

  async markRead(playerId: number, announcementId: number) {
    const row = await this.prisma.announcementDelivery.findUnique({
      where: {
        announcementId_playerId: { announcementId, playerId },
      },
    });
    if (!row) throw new NotFoundException('Announcement not found');

    if (!row.readAt) {
      await this.prisma.announcementDelivery.update({
        where: { id: row.id },
        data: { readAt: new Date() },
      });
    }

    return { ok: true, announcementId };
  }

  async markAllRead(playerId: number) {
    const result = await this.prisma.announcementDelivery.updateMany({
      where: { playerId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true, updated: result.count };
  }

  private serializeAdmin(
    row: {
      id: number;
      name: string;
      description: string;
      status: string;
      audienceType: string;
      targetAgentId: number | null;
      createdByAdminId: number | null;
      totalTargets: number;
      deliveredCount: number;
      cursorPlayerId: number;
      lastError: string | null;
      sentAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
    },
    targetAgentName: string | null = null,
  ) {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      status: row.status,
      audienceType: row.audienceType,
      targetAgentId: row.targetAgentId,
      targetAgentName,
      createdByAdminId: row.createdByAdminId,
      totalTargets: row.totalTargets,
      deliveredCount: row.deliveredCount,
      cursorPlayerId: row.cursorPlayerId,
      lastError: row.lastError,
      sentAt: row.sentAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
