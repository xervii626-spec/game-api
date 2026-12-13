import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { WalletBalanceService } from '../wallet/wallet-balance.service';
import { AuditService } from '../audit/audit.service';
import { SettingsService } from '../settings/settings.service';
import { AgentScopeService } from './agent-scope.service';
import { CreateSubAgentDto } from './dto/create-sub-agent.dto';
import { UpdateSubAgentDto } from './dto/update-sub-agent.dto';
import { CreateAgentPlayerDto } from './dto/create-agent-player.dto';
import { AgentUpdatePlayerDto } from './dto/agent-update-player.dto';
import { CreateMasterAgentDto } from './dto/create-master-agent.dto';
import { UpdateMasterAgentDto } from './dto/update-master-agent.dto';
import { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { BigWinService } from '../big-win/big-win.service';
import {
  LeaderboardService,
  LeaderboardMetric,
} from '../leaderboard/leaderboard.service';
import { LeaderboardPeriod } from '../leaderboard/leaderboard-period';
import { formatMoney, toDecimal } from '../common/utils/money.util';
import { parsePagination } from '../common/utils/pagination.util';
import { SubAgentBalanceService } from './sub-agent-balance.service';

@Injectable()
export class AgentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scope: AgentScopeService,
    private readonly balances: WalletBalanceService,
    private readonly subBalances: SubAgentBalanceService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly bigWins: BigWinService,
    private readonly leaderboard: LeaderboardService,
  ) {}

  // ─── Platform admin: master agents ─────────────────────────

  async createMasterAgent(dto: CreateMasterAgentDto) {
    const username = dto.username.trim();
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Phone number is required');

    const exists = await this.prisma.adminUser.findUnique({
      where: { username },
    });
    if (exists) throw new ConflictException('Username already exists');

    const initial = toDecimal(dto.initialBalanceMmk ?? '0');
    if (initial.lt(0)) {
      throw new BadRequestException('initialBalanceMmk cannot be negative');
    }

    const row = await this.prisma.adminUser.create({
      data: {
        username,
        displayName: dto.displayName.trim(),
        phone,
        role: 'master_agent',
        passwordHash: await bcrypt.hash(dto.password, 10),
        parentId: null,
        balanceMmk: initial,
      },
    });

    return {
      id: row.id,
      username: row.username,
      displayName: row.displayName,
      phone: row.phone,
      role: row.role,
      isActive: row.isActive,
      createdAt: row.createdAt,
      balanceMmk: this.subBalances.formatMmk(row.balanceMmk),
      subAgentCount: 0,
      directPlayerCount: 0,
    };
  }

  async listMasterAgents(params: {
    search?: string;
    active?: string;
    page?: number | string;
    limit?: number | string;
  } = {}) {
    const { page, limit, skip } = parsePagination(params);
    const where: Prisma.AdminUserWhereInput = { role: 'master_agent' };

    if (params.active === 'true') where.isActive = true;
    if (params.active === 'false') where.isActive = false;

    const q = params.search?.trim();
    if (q) {
      const asId = /^\d+$/.test(q) ? Number(q) : null;
      where.OR = [
        { username: { contains: q, mode: 'insensitive' } },
        { displayName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        ...(asId != null ? [{ id: asId }] : []),
      ];
    }

    const [rows, total] = await Promise.all([
      this.prisma.adminUser.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          username: true,
          displayName: true,
          phone: true,
          role: true,
          isActive: true,
          createdAt: true,
          balanceMmk: true,
          _count: { select: { children: true, players: true } },
        },
      }),
      this.prisma.adminUser.count({ where }),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        phone: r.phone,
        role: r.role,
        isActive: r.isActive,
        createdAt: r.createdAt,
        balanceMmk: this.subBalances.formatMmk(r.balanceMmk),
        subAgentCount: r._count.children,
        directPlayerCount: r._count.players,
      })),
    };
  }

  async updateMasterAgent(id: number, dto: UpdateMasterAgentDto) {
    const row = await this.prisma.adminUser.findUnique({ where: { id } });
    if (!row || row.role !== 'master_agent') {
      throw new NotFoundException('Master agent not found');
    }

    if (dto.username && dto.username.trim() !== row.username) {
      const taken = await this.prisma.adminUser.findFirst({
        where: { username: dto.username.trim(), NOT: { id } },
      });
      if (taken) throw new ConflictException('Username already exists');
    }

    const data: Prisma.AdminUserUpdateInput = {};
    if (dto.username !== undefined) {
      data.username = dto.username.trim();
    }
    if (dto.displayName !== undefined) {
      data.displayName = dto.displayName.trim();
    }
    if (dto.phone !== undefined) {
      const phone = normalizePhone(dto.phone);
      if (!phone) throw new BadRequestException('Phone number is required');
      data.phone = phone;
    }
    if (dto.password) {
      data.passwordHash = await bcrypt.hash(dto.password, 10);
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException('No fields to update');
    }

    const updated = await this.prisma.adminUser.update({
      where: { id },
      data,
      select: {
        id: true,
        username: true,
        displayName: true,
        phone: true,
        role: true,
        isActive: true,
        createdAt: true,
        balanceMmk: true,
        _count: { select: { children: true, players: true } },
      },
    });

    return {
      id: updated.id,
      username: updated.username,
      displayName: updated.displayName,
      phone: updated.phone,
      role: updated.role,
      isActive: updated.isActive,
      createdAt: updated.createdAt,
      balanceMmk: this.subBalances.formatMmk(updated.balanceMmk),
      subAgentCount: updated._count.children,
      directPlayerCount: updated._count.players,
    };
  }

  async adjustMasterAgentBalance(
    id: number,
    direction: 'credit' | 'debit',
    amountMmk: string,
    note?: string,
    adminId?: number,
  ) {
    const row = await this.prisma.adminUser.findUnique({
      where: { id },
      select: { id: true, username: true, role: true },
    });
    if (!row || row.role !== 'master_agent') {
      throw new NotFoundException('Master agent not found');
    }

    const balanceMmk =
      direction === 'credit'
        ? await this.subBalances.creditMaster(id, amountMmk)
        : await this.subBalances.debitMaster(id, amountMmk);

    await this.audit.log({
      action: 'AdminAdjustMasterBalance',
      adminId,
      request: { id, direction, amountMmk, note },
      response: { balanceMmk },
    });

    return {
      id: row.id,
      username: row.username,
      direction,
      amountMmk: this.subBalances.formatMmk(amountMmk),
      balanceMmk,
    };
  }

  async setMasterActive(id: number, isActive: boolean) {
    const row = await this.prisma.adminUser.findUnique({ where: { id } });
    if (!row || row.role !== 'master_agent') {
      throw new NotFoundException('Master agent not found');
    }
    const updated = await this.prisma.adminUser.update({
      where: { id },
      data: { isActive },
    });
    return {
      id: updated.id,
      username: updated.username,
      isActive: updated.isActive,
      balanceMmk: this.subBalances.formatMmk(updated.balanceMmk),
    };
  }

  // ─── Master: sub-agents ────────────────────────────────────

  async createSubAgent(master: AdminJwtPayload, dto: CreateSubAgentDto) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can create sub-agents');
    }
    const username = dto.username.trim();
    const exists = await this.prisma.adminUser.findUnique({
      where: { username },
    });
    if (exists) throw new ConflictException('Username already exists');

    const initial = toDecimal(dto.initialBalanceMmk ?? '0');
    if (initial.lt(0)) {
      throw new BadRequestException('initialBalanceMmk cannot be negative');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const row = await tx.adminUser.create({
        data: {
          username,
          displayName: dto.displayName.trim(),
          role: 'sub_agent',
          parentId: master.sub,
          passwordHash: await bcrypt.hash(dto.password, 10),
          balanceMmk: 0,
        },
      });

      let masterBalanceMmk: string | null = null;
      let balanceMmk = this.subBalances.formatMmk(0);
      if (initial.gt(0)) {
        const moved = await this.subBalances.transferMasterToSub(
          master.sub,
          row.id,
          initial,
          tx,
        );
        masterBalanceMmk = moved.masterBalanceMmk;
        balanceMmk = moved.subBalanceMmk;
      } else {
        const masterRow = await tx.adminUser.findUnique({
          where: { id: master.sub },
          select: { balanceMmk: true },
        });
        masterBalanceMmk = this.subBalances.formatMmk(
          masterRow?.balanceMmk ?? 0,
        );
      }

      return {
        id: row.id,
        username: row.username,
        displayName: row.displayName,
        role: row.role,
        parentId: row.parentId,
        isActive: row.isActive,
        balanceMmk,
        masterBalanceMmk,
      };
    });

    await this.audit.log({
      action: 'AgentCreateSub',
      adminId: master.sub,
      request: {
        username,
        displayName: dto.displayName,
        initialBalanceMmk: this.subBalances.formatMmk(initial),
      },
      response: {
        id: result.id,
        masterBalanceMmk: result.masterBalanceMmk,
      },
    });

    return result;
  }

  async updateSubAgent(
    master: AdminJwtPayload,
    id: number,
    dto: UpdateSubAgentDto,
  ) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can edit sub-agents');
    }
    const row = await this.prisma.adminUser.findFirst({
      where: { id, role: 'sub_agent', parentId: master.sub },
    });
    if (!row) throw new NotFoundException('Sub-agent not found');

    if (dto.username && dto.username.trim() !== row.username) {
      const taken = await this.prisma.adminUser.findFirst({
        where: { username: dto.username.trim(), NOT: { id } },
      });
      if (taken) throw new ConflictException('Username already exists');
    }

    const updated = await this.prisma.adminUser.update({
      where: { id },
      data: {
        ...(dto.username !== undefined ? { username: dto.username.trim() } : {}),
        ...(dto.displayName !== undefined
          ? { displayName: dto.displayName.trim() }
          : {}),
        ...(dto.password
          ? { passwordHash: await bcrypt.hash(dto.password, 10) }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        isActive: true,
        createdAt: true,
        balanceMmk: true,
        _count: { select: { players: true } },
      },
    });

    await this.audit.log({
      action: 'AgentUpdateSub',
      adminId: master.sub,
      request: {
        id,
        username: dto.username,
        displayName: dto.displayName,
        isActive: dto.isActive,
        passwordChanged: Boolean(dto.password),
      },
      response: { id },
    });

    return {
      id: updated.id,
      username: updated.username,
      displayName: updated.displayName,
      role: updated.role,
      isActive: updated.isActive,
      createdAt: updated.createdAt,
      balanceMmk: this.subBalances.formatMmk(updated.balanceMmk),
      playerCount: updated._count.players,
    };
  }

  async adjustSubAgentBalance(
    master: AdminJwtPayload,
    id: number,
    direction: 'credit' | 'debit',
    amountMmk: string,
    note?: string,
  ) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can adjust sub-agent balance');
    }
    const row = await this.prisma.adminUser.findFirst({
      where: { id, role: 'sub_agent', parentId: master.sub },
      select: { id: true, username: true },
    });
    if (!row) throw new NotFoundException('Sub-agent not found');

    const moved =
      direction === 'credit'
        ? await this.subBalances.transferMasterToSub(master.sub, id, amountMmk)
        : await this.subBalances.transferSubToMaster(master.sub, id, amountMmk);

    await this.audit.log({
      action: 'AgentAdjustSubBalance',
      adminId: master.sub,
      request: { id, direction, amountMmk, note },
      response: moved,
    });

    return {
      id: row.id,
      username: row.username,
      direction,
      amountMmk: this.subBalances.formatMmk(amountMmk),
      balanceMmk: moved.subBalanceMmk,
      masterBalanceMmk: moved.masterBalanceMmk,
    };
  }

  async listSubAgents(master: AdminJwtPayload) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can list sub-agents');
    }
    const rows = await this.prisma.adminUser.findMany({
      where: { parentId: master.sub, role: 'sub_agent' },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        isActive: true,
        createdAt: true,
        balanceMmk: true,
        _count: { select: { players: true } },
      },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        role: r.role,
        isActive: r.isActive,
        createdAt: r.createdAt,
        balanceMmk: this.subBalances.formatMmk(r.balanceMmk),
        playerCount: r._count.players,
      })),
    };
  }

  // ─── Sub → Master balance requests ─────────────────────────

  async createBalanceRequest(
    agent: AdminJwtPayload,
    amountMmk: string,
    note?: string,
  ) {
    if (agent.role !== 'sub_agent') {
      throw new ForbiddenException('Only sub-agents can request balance');
    }
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('amountMmk must be greater than 0');
    }

    const sub = await this.prisma.adminUser.findUnique({
      where: { id: agent.sub },
      select: {
        id: true,
        parentId: true,
        isActive: true,
        role: true,
        balanceMmk: true,
      },
    });
    if (!sub?.isActive || sub.role !== 'sub_agent' || !sub.parentId) {
      throw new BadRequestException('Sub-agent has no master');
    }

    const created = await this.prisma.subAgentBalanceRequest.create({
      data: {
        subAgentId: agent.sub,
        masterId: sub.parentId,
        amountMmk: amount,
        status: 'pending',
        note: note?.trim() || null,
      },
      include: {
        subAgent: {
          select: { id: true, username: true, displayName: true, balanceMmk: true },
        },
      },
    });

    await this.audit.log({
      action: 'AgentBalanceRequestCreate',
      adminId: agent.sub,
      request: { amountMmk: this.subBalances.formatMmk(amount), note },
      response: { id: created.id, masterId: sub.parentId },
    });

    return this.serializeBalanceRequest(created, created.subAgent);
  }

  async listBalanceRequests(
    agent: AdminJwtPayload,
    params: { status?: string; page?: number; limit?: number } = {},
  ) {
    const { page, limit, skip } = parsePagination(params);
    const where: Prisma.SubAgentBalanceRequestWhereInput = {};
    if (agent.role === 'master_agent') {
      where.masterId = agent.sub;
    } else if (agent.role === 'sub_agent') {
      where.subAgentId = agent.sub;
    } else {
      throw new ForbiddenException('Agents only');
    }
    if (
      params.status === 'pending' ||
      params.status === 'approved' ||
      params.status === 'rejected'
    ) {
      where.status = params.status;
    }

    const [rows, total] = await Promise.all([
      this.prisma.subAgentBalanceRequest.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take: limit,
        include: {
          subAgent: {
            select: { id: true, username: true, displayName: true, balanceMmk: true },
          },
        },
      }),
      this.prisma.subAgentBalanceRequest.count({ where }),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((r) => this.serializeBalanceRequest(r, r.subAgent)),
    };
  }

  async approveBalanceRequest(
    master: AdminJwtPayload,
    id: number,
    note?: string,
  ) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can approve');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: number; status: string }[]>`
        SELECT id, status FROM sub_agent_balance_requests WHERE id = ${id} FOR UPDATE
      `;
      const lock = locked[0];
      if (!lock) throw new NotFoundException('Balance request not found');
      if (lock.status !== 'pending') {
        throw new BadRequestException('Request is not pending');
      }

      const row = await tx.subAgentBalanceRequest.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Balance request not found');
      if (row.masterId !== master.sub) {
        throw new ForbiddenException('Not your sub-agent request');
      }

      const moved = await this.subBalances.transferMasterToSub(
        master.sub,
        row.subAgentId,
        row.amountMmk,
        tx,
      );

      const updated = await tx.subAgentBalanceRequest.update({
        where: { id },
        data: {
          status: 'approved',
          reviewedById: master.sub,
          reviewerNote: note?.trim() || null,
          reviewedAt: new Date(),
        },
        include: {
          subAgent: {
            select: { id: true, username: true, displayName: true, balanceMmk: true },
          },
        },
      });

      await this.audit.log({
        action: 'AgentBalanceRequestApprove',
        adminId: master.sub,
        request: { id, note },
        response: {
          ...moved,
          amountMmk: this.subBalances.formatMmk(row.amountMmk),
        },
      });

      return { updated, ...moved };
    });

    return {
      ...this.serializeBalanceRequest(result.updated, result.updated.subAgent),
      balanceMmk: result.subBalanceMmk,
      masterBalanceMmk: result.masterBalanceMmk,
    };
  }

  async rejectBalanceRequest(
    master: AdminJwtPayload,
    id: number,
    note?: string,
  ) {
    if (master.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can reject');
    }

    const row = await this.prisma.subAgentBalanceRequest.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Balance request not found');
    if (row.masterId !== master.sub) {
      throw new ForbiddenException('Not your sub-agent request');
    }
    if (row.status !== 'pending') {
      throw new BadRequestException('Request is not pending');
    }

    const updated = await this.prisma.subAgentBalanceRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        reviewedById: master.sub,
        reviewerNote: note?.trim() || null,
        reviewedAt: new Date(),
      },
      include: {
        subAgent: {
          select: { id: true, username: true, displayName: true, balanceMmk: true },
        },
      },
    });

    await this.audit.log({
      action: 'AgentBalanceRequestReject',
      adminId: master.sub,
      request: { id, note },
      response: { id },
    });

    return this.serializeBalanceRequest(updated, updated.subAgent);
  }

  // ─── Master → Admin balance requests ───────────────────────

  async createMasterBalanceRequest(
    agent: AdminJwtPayload,
    amountMmk: string,
    note?: string,
  ) {
    if (agent.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents can request float from admin');
    }
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('amountMmk must be greater than 0');
    }

    const master = await this.prisma.adminUser.findUnique({
      where: { id: agent.sub },
      select: {
        id: true,
        isActive: true,
        role: true,
        balanceMmk: true,
        username: true,
        displayName: true,
      },
    });
    if (!master?.isActive || master.role !== 'master_agent') {
      throw new BadRequestException('Master agent not found');
    }

    const created = await this.prisma.masterAgentBalanceRequest.create({
      data: {
        masterId: agent.sub,
        amountMmk: amount,
        status: 'pending',
        note: note?.trim() || null,
      },
      include: {
        master: {
          select: {
            id: true,
            username: true,
            displayName: true,
            balanceMmk: true,
          },
        },
      },
    });

    await this.audit.log({
      action: 'MasterBalanceRequestCreate',
      adminId: agent.sub,
      request: { amountMmk: this.subBalances.formatMmk(amount), note },
      response: { id: created.id },
    });

    return this.serializeMasterBalanceRequest(created, created.master);
  }

  async listMasterBalanceRequestsForAgent(
    agent: AdminJwtPayload,
    params: { status?: string; page?: number; limit?: number } = {},
  ) {
    if (agent.role !== 'master_agent') {
      throw new ForbiddenException('Only master agents');
    }
    return this.listMasterBalanceRequests({
      ...params,
      masterId: agent.sub,
    });
  }

  async listMasterBalanceRequests(
    params: {
      status?: string;
      page?: number;
      limit?: number;
      masterId?: number;
    } = {},
  ) {
    const { page, limit, skip } = parsePagination(params);
    const where: Prisma.MasterAgentBalanceRequestWhereInput = {};
    if (params.masterId != null) where.masterId = params.masterId;
    if (
      params.status === 'pending' ||
      params.status === 'approved' ||
      params.status === 'rejected'
    ) {
      where.status = params.status;
    }

    const [rows, total] = await Promise.all([
      this.prisma.masterAgentBalanceRequest.findMany({
        where,
        orderBy: { id: 'desc' },
        skip,
        take: limit,
        include: {
          master: {
            select: {
              id: true,
              username: true,
              displayName: true,
              balanceMmk: true,
            },
          },
        },
      }),
      this.prisma.masterAgentBalanceRequest.count({ where }),
    ]);

    return {
      page,
      limit,
      total,
      items: rows.map((r) => this.serializeMasterBalanceRequest(r, r.master)),
    };
  }

  async approveMasterBalanceRequest(
    adminId: number,
    id: number,
    note?: string,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: number; status: string }[]>`
        SELECT id, status FROM master_agent_balance_requests WHERE id = ${id} FOR UPDATE
      `;
      const lock = locked[0];
      if (!lock) throw new NotFoundException('Balance request not found');
      if (lock.status !== 'pending') {
        throw new BadRequestException('Request is not pending');
      }

      const row = await tx.masterAgentBalanceRequest.findUnique({
        where: { id },
      });
      if (!row) throw new NotFoundException('Balance request not found');

      const balanceMmk = await this.subBalances.creditMaster(
        row.masterId,
        row.amountMmk,
        tx,
      );

      const updated = await tx.masterAgentBalanceRequest.update({
        where: { id },
        data: {
          status: 'approved',
          reviewedById: adminId,
          reviewerNote: note?.trim() || null,
          reviewedAt: new Date(),
        },
        include: {
          master: {
            select: {
              id: true,
              username: true,
              displayName: true,
              balanceMmk: true,
            },
          },
        },
      });

      await this.audit.log({
        action: 'MasterBalanceRequestApprove',
        adminId,
        request: { id, note },
        response: {
          balanceMmk,
          amountMmk: this.subBalances.formatMmk(row.amountMmk),
        },
      });

      return { updated, balanceMmk };
    });

    return {
      ...this.serializeMasterBalanceRequest(
        result.updated,
        result.updated.master,
      ),
      balanceMmk: result.balanceMmk,
    };
  }

  async rejectMasterBalanceRequest(
    adminId: number,
    id: number,
    note?: string,
  ) {
    const row = await this.prisma.masterAgentBalanceRequest.findUnique({
      where: { id },
    });
    if (!row) throw new NotFoundException('Balance request not found');
    if (row.status !== 'pending') {
      throw new BadRequestException('Request is not pending');
    }

    const updated = await this.prisma.masterAgentBalanceRequest.update({
      where: { id },
      data: {
        status: 'rejected',
        reviewedById: adminId,
        reviewerNote: note?.trim() || null,
        reviewedAt: new Date(),
      },
      include: {
        master: {
          select: {
            id: true,
            username: true,
            displayName: true,
            balanceMmk: true,
          },
        },
      },
    });

    await this.audit.log({
      action: 'MasterBalanceRequestReject',
      adminId,
      request: { id, note },
      response: { id },
    });

    return this.serializeMasterBalanceRequest(updated, updated.master);
  }

  private serializeMasterBalanceRequest(
    row: {
      id: number;
      masterId: number;
      amountMmk: Prisma.Decimal;
      status: string;
      note: string | null;
      reviewerNote: string | null;
      reviewedAt: Date | null;
      createdAt: Date;
    },
    master?: {
      id: number;
      username?: string;
      displayName?: string;
      balanceMmk?: Prisma.Decimal;
    } | null,
  ) {
    return {
      id: row.id,
      masterId: row.masterId,
      amountMmk: this.subBalances.formatMmk(row.amountMmk),
      status: row.status,
      note: row.note,
      reviewerNote: row.reviewerNote,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
      master: master
        ? {
            id: master.id,
            username: master.username ?? null,
            displayName: master.displayName ?? null,
            balanceMmk:
              master.balanceMmk != null
                ? this.subBalances.formatMmk(master.balanceMmk)
                : null,
          }
        : null,
    };
  }

  private serializeBalanceRequest(
    row: {
      id: number;
      subAgentId: number;
      masterId: number;
      amountMmk: Prisma.Decimal;
      status: string;
      note: string | null;
      reviewerNote: string | null;
      reviewedAt: Date | null;
      createdAt: Date;
    },
    sub?: {
      id: number;
      username?: string;
      displayName?: string;
      balanceMmk?: Prisma.Decimal;
    } | null,
  ) {
    return {
      id: row.id,
      subAgentId: row.subAgentId,
      masterId: row.masterId,
      amountMmk: this.subBalances.formatMmk(row.amountMmk),
      status: row.status,
      note: row.note,
      reviewerNote: row.reviewerNote,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
      subAgent: sub
        ? {
            id: sub.id,
            username: sub.username ?? null,
            displayName: sub.displayName ?? null,
            balanceMmk:
              sub.balanceMmk != null
                ? this.subBalances.formatMmk(sub.balanceMmk)
                : null,
          }
        : null,
    };
  }

  /** Platform admin: all sub-agents (for announcement targeting). */
  async listAllSubAgents() {
    const rows = await this.prisma.adminUser.findMany({
      where: { role: 'sub_agent' },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        isActive: true,
        parentId: true,
        parent: {
          select: { id: true, username: true, displayName: true },
        },
        _count: { select: { players: true } },
      },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        role: r.role,
        isActive: r.isActive,
        parentId: r.parentId,
        parentName: r.parent
          ? r.parent.displayName?.trim() || r.parent.username
          : null,
        playerCount: r._count.players,
      })),
    };
  }

  // ─── Agents: players ───────────────────────────────────────

  async createPlayer(agent: AdminJwtPayload, dto: CreateAgentPlayerDto) {
    if (agent.role !== 'master_agent' && agent.role !== 'sub_agent') {
      throw new ForbiddenException('Agents only');
    }
    const username = dto.username.trim();
    const nickname = dto.nickname.trim();
    const taken = await this.prisma.player.findFirst({
      where: { OR: [{ username }, { nickname }] },
    });
    if (taken) {
      throw new ConflictException('Username or nickname already exists');
    }

    const player = await this.prisma.player.create({
      data: {
        username,
        nickname,
        passwordHash: await bcrypt.hash(dto.password, 10),
        currency: 'USD',
        country: dto.country?.toUpperCase() ?? null,
        agentId: agent.sub,
        wallet: { create: { realBalance: new Prisma.Decimal(0) } },
      },
      include: { wallet: true },
    });

    await this.audit.log({
      action: 'AgentCreatePlayer',
      adminId: agent.sub,
      playerId: player.id,
      request: { username, nickname },
      response: { id: player.id },
    });

    return this.serializePlayer(player);
  }

  async updatePlayer(
    agent: AdminJwtPayload,
    playerId: number,
    dto: AgentUpdatePlayerDto,
  ) {
    const owned = await this.scope.assertPlayerOwned(
      agent.sub,
      agent.role,
      playerId,
    );
    if (!owned) throw new ForbiddenException('Player not in your downline');

    const player = await this.prisma.player.findUnique({
      where: { id: playerId },
    });
    if (!player) throw new NotFoundException('Player not found');

    if (dto.username && dto.username.trim() !== player.username) {
      const taken = await this.prisma.player.findFirst({
        where: { username: dto.username.trim(), NOT: { id: playerId } },
      });
      if (taken) throw new ConflictException('Username already exists');
    }

    if (dto.nickname && dto.nickname.trim() !== player.nickname) {
      const taken = await this.prisma.player.findFirst({
        where: { nickname: dto.nickname.trim(), NOT: { id: playerId } },
      });
      if (taken) throw new ConflictException('Nickname already exists');
    }

    const data: Prisma.PlayerUpdateInput = {};
    if (dto.username != null) data.username = dto.username.trim();
    if (dto.nickname != null) data.nickname = dto.nickname.trim();
    if (dto.country !== undefined) {
      data.country =
        dto.country === null || dto.country === ''
          ? null
          : dto.country.toUpperCase();
    }
    if (dto.password) {
      data.passwordHash = await bcrypt.hash(dto.password, 10);
    }

    const updated = await this.prisma.player.update({
      where: { id: playerId },
      data,
      include: { wallet: true },
    });

    await this.audit.log({
      action: 'AgentUpdatePlayer',
      playerId,
      adminId: agent.sub,
      request: {
        username: dto.username,
        nickname: dto.nickname,
        country: dto.country,
        passwordChanged: Boolean(dto.password),
      },
      response: { id: playerId },
    });

    return this.serializePlayer(updated);
  }

  async listPlayers(
    agent: AdminJwtPayload,
    page = 1,
    limit = 50,
    opts?: { search?: string; blocked?: string },
  ) {
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;
    const agentIds =
      agent.role === 'master_agent'
        ? await this.scope.agentIdsInTree(agent.sub)
        : [agent.sub];

    const where: Prisma.PlayerWhereInput = {
      agentId: { in: agentIds },
    };

    if (opts?.search) {
      const q = opts.search.trim();
      if (q) {
        const asId = Number(q);
        where.OR = [
          { username: { contains: q, mode: 'insensitive' } },
          { nickname: { contains: q, mode: 'insensitive' } },
          ...(Number.isInteger(asId) && asId > 0 ? [{ id: asId }] : []),
        ];
      }
    }
    if (opts?.blocked === 'true') where.isBlocked = true;
    if (opts?.blocked === 'false') where.isBlocked = false;

    const [items, total] = await Promise.all([
      this.prisma.player.findMany({
        where,
        skip,
        take,
        orderBy: { id: 'desc' },
        include: { wallet: true },
      }),
      this.prisma.player.count({ where }),
    ]);

    return {
      page,
      limit: take,
      total,
      items: items.map((p) => this.serializePlayer(p)),
    };
  }

  async adjustPlayerBalance(
    agent: AdminJwtPayload,
    playerId: number,
    direction: 'credit' | 'debit',
    amount: string,
    note?: string,
  ) {
    if (agent.role !== 'master_agent') {
      throw new ForbiddenException(
        'Only master agents can adjust balances. Sub-agents must request deposit/withdraw.',
      );
    }
    const owned = await this.scope.assertPlayerOwned(
      agent.sub,
      agent.role,
      playerId,
    );
    if (!owned) throw new ForbiddenException('Player not in your downline');

    const value = toDecimal(amount);
    if (value.lte(0)) {
      throw new BadRequestException('Amount must be greater than 0');
    }

    const snap =
      direction === 'credit'
        ? await this.balances.creditReal(playerId, amount)
        : await this.balances.debitReal(playerId, amount);

    await this.prisma.walletLedger.create({
      data: {
        playerId,
        adminId: agent.sub,
        type: direction === 'credit' ? 'agent_credit' : 'agent_debit',
        amount: new Prisma.Decimal(formatMoney(value)),
        balanceAfter: new Prisma.Decimal(snap.realBalance),
        currency: 'USD',
        note: note ?? `agent ${direction}`,
      },
    });

    await this.audit.log({
      action: direction === 'credit' ? 'AgentCredit' : 'AgentDebit',
      adminId: agent.sub,
      playerId,
      request: { amount, note },
      response: { balance: snap.realBalance },
    });

    return { playerId, direction, amount: formatMoney(value), balance: snap };
  }

  // ─── Win / Lose dashboard ──────────────────────────────────

  async winLoseSummary(agent: AdminJwtPayload) {
    const agentIds =
      agent.role === 'master_agent'
        ? await this.scope.agentIdsInTree(agent.sub)
        : [agent.sub];
    const playerScope = { agentId: { in: agentIds } };

    const [
      playerCount,
      mmkPerUsd,
      pendingDeposits,
      pendingWithdrawals,
      betAgg,
      winAgg,
    ] = await Promise.all([
      this.prisma.player.count({ where: playerScope }),
      this.settings.getMmkPerUsd(),
      this.prisma.paymentRequest.count({
        where: {
          status: 'pending',
          type: 'deposit',
          agentId: { in: agentIds },
        },
      }),
      this.prisma.paymentRequest.count({
        where: {
          status: 'pending',
          type: 'withdraw',
          agentId: { in: agentIds },
        },
      }),
      this.prisma.transaction.aggregate({
        where: {
          player: playerScope,
          direction: 'withdraw',
          status: { not: 'rolled_back' },
        },
        _sum: { amount: true },
      }),
      this.prisma.transaction.aggregate({
        where: {
          player: playerScope,
          direction: 'deposit',
          status: { not: 'rolled_back' },
        },
        _sum: { amount: true },
      }),
    ]);

    if (playerCount === 0) {
      return {
        playerCount: 0,
        pendingDeposits,
        pendingWithdrawals,
        totalBetUsd: '0',
        totalWinUsd: '0',
        totalBetMmk: '0.00',
        totalWinMmk: '0.00',
        netUsd: '0',
        netMmk: '0.00',
        mmkPerUsd,
        walletCurrency: 'USD',
        displayCurrency: 'MMK',
      };
    }

    const totalBetUsd = (betAgg._sum.amount ?? new Prisma.Decimal(0)).toString();
    const totalWinUsd = (winAgg._sum.amount ?? new Prisma.Decimal(0)).toString();
    const net = toDecimal(totalWinUsd).minus(toDecimal(totalBetUsd));

    return {
      playerCount,
      pendingDeposits,
      pendingWithdrawals,
      totalBetUsd,
      totalWinUsd,
      totalBetMmk: this.settings.usdToMmk(totalBetUsd, mmkPerUsd),
      totalWinMmk: this.settings.usdToMmk(totalWinUsd, mmkPerUsd),
      netUsd: formatMoney(net),
      netMmk: this.settings.usdToMmk(formatMoney(net), mmkPerUsd),
      mmkPerUsd,
      walletCurrency: 'USD',
      displayCurrency: 'MMK',
    };
  }

  async winLoseActivity(
    agent: AdminJwtPayload,
    page = 1,
    limit = 20,
  ) {
    const agentIds =
      agent.role === 'master_agent'
        ? await this.scope.agentIdsInTree(agent.sub)
        : [agent.sub];
    const take = Math.min(Math.max(limit, 1), 100);
    const skip = (Math.max(page, 1) - 1) * take;
    const mmkPerUsd = await this.settings.getMmkPerUsd();

    const where: Prisma.TransactionWhereInput = {
      player: { agentId: { in: agentIds } },
      direction: { in: ['withdraw', 'deposit'] },
    };

    const [rows, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          player: { select: { id: true, username: true, nickname: true } },
        },
      }),
      this.prisma.transaction.count({ where }),
    ]);

    return {
      page,
      limit: take,
      total,
      mmkPerUsd,
      items: rows.map((t) => {
        const amountUsd = t.amount.toString();
        const feeUsd = t.feeUsd?.toString?.() ?? '0';
        const isWin = t.direction === 'deposit';
        const isBet = t.direction === 'withdraw';
        // Activity: Bet / Win. Status: Win only on wins; Bet rows show "—".
        const activity = isBet ? 'Bet' : isWin ? 'Win' : t.direction;
        const statusLabel =
          t.status === 'rolled_back'
            ? 'Rolled back'
            : isWin
              ? 'Win'
              : null;
        const kind = isBet ? 'Lose' : 'Win';
        const feeMmk =
          isWin && Number(feeUsd) > 0
            ? this.settings.usdToMmk(feeUsd, mmkPerUsd)
            : null;
        return {
          id: t.id,
          createdAt: t.createdAt.toISOString(),
          playerId: t.playerId,
          username: t.player.username,
          nickname: t.player.nickname,
          kind,
          activity,
          direction: t.direction,
          amountUsd,
          amountMmk: this.settings.usdToMmk(amountUsd, mmkPerUsd),
          feeUsd: isWin ? feeUsd : null,
          feeMmk,
          feePercent: isWin ? (t.feePercent?.toString?.() ?? '0') : null,
          gameId: t.gameId,
          status: t.status,
          statusLabel,
        };
      }),
    };
  }

  async listBigWins(agent: AdminJwtPayload, page = 1, limit = 30) {
    const agentIds =
      agent.role === 'master_agent'
        ? await this.scope.agentIdsInTree(agent.sub)
        : [agent.sub];
    return this.bigWins.listForAgentIds(agentIds, { page, limit });
  }

  async listLeaderboard(
    agent: AdminJwtPayload,
    metric: LeaderboardMetric = 'win',
    period: LeaderboardPeriod = 'day',
    limit = 50,
    startDate: string | null = null,
    endDate: string | null = null,
  ) {
    const agentIds =
      agent.role === 'master_agent'
        ? await this.scope.agentIdsInTree(agent.sub)
        : [agent.sub];
    return this.leaderboard.list({
      metric,
      period,
      startDate,
      endDate,
      limit,
      agentIds,
      maskNames: false,
    });
  }

  private serializePlayer(p: {
    id: number;
    username: string;
    nickname: string;
    currency: string;
    country: string | null;
    isBlocked: boolean;
    agentId: number | null;
    createdAt: Date;
    wallet: {
      realBalance: Prisma.Decimal;
      bonusMoney: Prisma.Decimal;
    } | null;
  }) {
    return {
      id: p.id,
      username: p.username,
      nickname: p.nickname,
      currency: p.currency,
      country: p.country,
      isBlocked: p.isBlocked,
      agentId: p.agentId,
      createdAt: p.createdAt,
      wallet: p.wallet
        ? {
            realBalance: p.wallet.realBalance.toString(),
            bonusMoney: p.wallet.bonusMoney.toString(),
          }
        : null,
    };
  }
}

function normalizePhone(raw: string): string {
  return raw.replace(/[^\d+]/g, '').trim();
}
