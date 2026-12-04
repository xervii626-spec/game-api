import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAdDto } from './dto/create-ad.dto';
import { UpdateAdDto } from './dto/update-ad.dto';
import { parsePagination } from '../common/utils/pagination.util';
import { rewriteLocalMediaUrl } from '../common/utils/media-url.util';

@Injectable()
export class AdsService {
  constructor(private readonly prisma: PrismaService) {}

  async listAdmin(params: {
    page?: number | string;
    limit?: number | string;
  } = {}) {
    const { page, limit, skip } = parsePagination(params);
    const [rows, total] = await Promise.all([
      this.prisma.adBanner.findMany({
        orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
        skip,
        take: limit,
      }),
      this.prisma.adBanner.count(),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((r) => this.serialize(r)),
    };
  }

  async listPublic() {
    const rows = await this.prisma.adBanner.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'desc' }],
      take: 20,
      select: {
        id: true,
        imageUrl: true,
        sortOrder: true,
      },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        imageUrl: rewriteLocalMediaUrl(r.imageUrl) ?? r.imageUrl,
        sortOrder: r.sortOrder,
      })),
    };
  }

  async create(dto: CreateAdDto) {
    const imageUrl = dto.imageUrl.trim();
    if (!imageUrl) throw new BadRequestException('imageUrl is required');
    const row = await this.prisma.adBanner.create({
      data: {
        imageUrl,
        imageKey: dto.imageKey?.trim() || null,
        sortOrder: dto.sortOrder ?? 0,
        isActive: dto.isActive ?? true,
      },
    });
    return this.serialize(row);
  }

  async update(id: number, dto: UpdateAdDto) {
    const existing = await this.prisma.adBanner.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ad not found');

    const data: {
      imageUrl?: string;
      imageKey?: string | null;
      sortOrder?: number;
      isActive?: boolean;
    } = {};
    if (dto.imageUrl !== undefined) data.imageUrl = dto.imageUrl.trim();
    if (dto.imageKey !== undefined) {
      data.imageKey = dto.imageKey.trim() || null;
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('Nothing to update');
    }

    const row = await this.prisma.adBanner.update({ where: { id }, data });
    return this.serialize(row);
  }

  async setActive(id: number, isActive: boolean) {
    const existing = await this.prisma.adBanner.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ad not found');
    const row = await this.prisma.adBanner.update({
      where: { id },
      data: { isActive },
    });
    return this.serialize(row);
  }

  async remove(id: number) {
    const existing = await this.prisma.adBanner.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ad not found');
    await this.prisma.adBanner.delete({ where: { id } });
    return { ok: true, id };
  }

  private serialize(row: {
    id: number;
    imageUrl: string;
    imageKey: string | null;
    sortOrder: number;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      imageUrl: rewriteLocalMediaUrl(row.imageUrl) ?? row.imageUrl,
      imageKey: row.imageKey,
      sortOrder: row.sortOrder,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
