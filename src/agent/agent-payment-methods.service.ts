import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AdminJwtPayload } from '../admin/admin-jwt.strategy';
import { CreateAgentPaymentMethodDto } from './dto/create-agent-payment-method.dto';
import { UpdateAgentPaymentMethodDto } from './dto/update-agent-payment-method.dto';
import { rewriteLocalMediaUrl } from '../common/utils/media-url.util';

@Injectable()
export class AgentPaymentMethodsService {
  constructor(private readonly prisma: PrismaService) {}

  async listMine(agent: AdminJwtPayload, type?: string) {
    this.assertAgent(agent);
    const where: { agentId: number; type?: string } = { agentId: agent.sub };
    if (type === 'deposit' || type === 'withdraw') where.type = type;

    const items = await this.prisma.agentPaymentMethod.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return { items: items.map((m) => this.serialize(m)) };
  }

  async create(agent: AdminJwtPayload, dto: CreateAgentPaymentMethodDto) {
    this.assertAgent(agent);
    const phone = this.normalizePhone(dto.phone);
    if (dto.type === 'deposit' && !phone) {
      throw new BadRequestException(
        'Deposit methods require a receive phone number',
      );
    }

    const row = await this.prisma.agentPaymentMethod.create({
      data: {
        agentId: agent.sub,
        type: dto.type,
        name: dto.name.trim(),
        // Withdraw methods are name + logo only — never store phone/account
        phone: dto.type === 'deposit' ? phone : null,
        accountName:
          dto.type === 'deposit' ? dto.accountName?.trim() || null : null,
        logoUrl: dto.logoUrl?.trim() || null,
      },
    });
    return this.serialize(row);
  }

  async update(
    agent: AdminJwtPayload,
    id: number,
    dto: UpdateAgentPaymentMethodDto,
  ) {
    this.assertAgent(agent);
    const existing = await this.prisma.agentPaymentMethod.findUnique({
      where: { id },
    });
    if (!existing || existing.agentId !== agent.sub) {
      throw new NotFoundException('Payment method not found');
    }

    const data: {
      name?: string;
      phone?: string | null;
      accountName?: string | null;
      isActive?: boolean;
      logoUrl?: string | null;
    } = {};

    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.phone !== undefined) {
      data.phone =
        dto.phone === null || dto.phone === ''
          ? null
          : this.normalizePhone(dto.phone);
    }
    if (dto.accountName !== undefined) {
      data.accountName =
        dto.accountName === null || dto.accountName === ''
          ? null
          : dto.accountName.trim();
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.logoUrl !== undefined) {
      data.logoUrl = dto.logoUrl?.trim() ? dto.logoUrl.trim() : null;
    }
    // Withdraw methods stay name + logo only
    if (existing.type === 'withdraw') {
      data.phone = null;
      data.accountName = null;
    }

    const nextType = existing.type;
    const nextPhone =
      data.phone !== undefined ? data.phone : existing.phone;
    if (nextType === 'deposit' && !nextPhone) {
      throw new BadRequestException(
        'Deposit methods require a receive phone number',
      );
    }

    const updated = await this.prisma.agentPaymentMethod.update({
      where: { id },
      data,
    });
    return this.serialize(updated);
  }

  async remove(agent: AdminJwtPayload, id: number) {
    this.assertAgent(agent);
    const existing = await this.prisma.agentPaymentMethod.findUnique({
      where: { id },
    });
    if (!existing || existing.agentId !== agent.sub) {
      throw new NotFoundException('Payment method not found');
    }
    // Soft-delete so historical payment requests keep the FK
    const updated = await this.prisma.agentPaymentMethod.update({
      where: { id },
      data: { isActive: false },
    });
    return this.serialize(updated);
  }

  private assertAgent(agent: AdminJwtPayload) {
    if (agent.role !== 'master_agent' && agent.role !== 'sub_agent') {
      throw new ForbiddenException('Agents only');
    }
  }

  private normalizePhone(raw?: string | null): string | null {
    if (!raw) return null;
    const cleaned = raw.replace(/[^\d+]/g, '').trim();
    return cleaned || null;
  }

  private serialize(row: {
    id: number;
    agentId: number;
    type: string;
    name: string;
    phone: string | null;
    accountName: string | null;
    logoUrl: string | null;
    isActive: boolean;
    sortOrder: number;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      agentId: row.agentId,
      type: row.type,
      name: row.name,
      phone: row.phone,
      accountName: row.accountName,
      logoUrl: rewriteLocalMediaUrl(row.logoUrl),
      isActive: row.isActive,
      sortOrder: row.sortOrder,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
