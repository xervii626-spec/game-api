import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateFaqDto } from './dto/create-faq.dto';
import { UpdateFaqDto } from './dto/update-faq.dto';
import { parsePagination } from '../common/utils/pagination.util';

@Injectable()
export class FaqService {
  constructor(private readonly prisma: PrismaService) {}

  async listAdmin(params: {
    active?: string;
    page?: number | string;
    limit?: number | string;
  } = {}) {
    const { page, limit, skip } = parsePagination(params);
    const where: { isActive?: boolean } = {};
    if (params.active === 'true') where.isActive = true;
    if (params.active === 'false') where.isActive = false;

    const [rows, total] = await Promise.all([
      this.prisma.faq.findMany({
        where,
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.faq.count({ where }),
    ]);
    return {
      page,
      limit,
      total,
      items: rows.map((r) => this.serialize(r)),
    };
  }

  async listActive() {
    const rows = await this.prisma.faq.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        question: true,
        answer: true,
        sortOrder: true,
      },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        question: r.question,
        answer: r.answer,
        sortOrder: r.sortOrder,
      })),
    };
  }

  async create(dto: CreateFaqDto) {
    const question = dto.question.trim();
    const answer = dto.answer.trim();
    if (!question || !answer) {
      throw new BadRequestException('Question and answer are required');
    }
    const row = await this.prisma.faq.create({
      data: {
        question,
        answer,
        sortOrder: dto.sortOrder ?? 0,
        isActive: true,
      },
    });
    return this.serialize(row);
  }

  async update(id: number, dto: UpdateFaqDto) {
    const existing = await this.prisma.faq.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('FAQ not found');

    const data: {
      question?: string;
      answer?: string;
      sortOrder?: number;
    } = {};
    if (dto.question !== undefined) {
      const question = dto.question.trim();
      if (!question) throw new BadRequestException('Question is required');
      data.question = question;
    }
    if (dto.answer !== undefined) {
      const answer = dto.answer.trim();
      if (!answer) throw new BadRequestException('Answer is required');
      data.answer = answer;
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('Nothing to update');
    }

    const row = await this.prisma.faq.update({
      where: { id },
      data,
    });
    return this.serialize(row);
  }

  async setActive(id: number, isActive: boolean) {
    const existing = await this.prisma.faq.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('FAQ not found');
    const row = await this.prisma.faq.update({
      where: { id },
      data: { isActive },
    });
    return this.serialize(row);
  }

  async remove(id: number) {
    const existing = await this.prisma.faq.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('FAQ not found');

    // Chat messages may reference this FAQ — detach before delete
    await this.prisma.chatMessage.updateMany({
      where: { faqId: id },
      data: { faqId: null },
    });
    await this.prisma.faq.delete({ where: { id } });
    return { ok: true, id };
  }

  private serialize(row: {
    id: number;
    question: string;
    answer: string;
    sortOrder: number;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: row.id,
      question: row.question,
      answer: row.answer,
      sortOrder: row.sortOrder,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
