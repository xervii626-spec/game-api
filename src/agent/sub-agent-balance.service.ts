import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { toDecimal } from '../common/utils/money.util';

type Tx = Prisma.TransactionClient;

/**
 * Sub-agent float credit in MMK.
 * - Master players: no balance rule (skipped when agent is not sub_agent)
 * - Deposit approve → debit sub float
 * - Withdraw approve → credit sub float
 * Amount is always MMK; payment method does not matter.
 */
@Injectable()
export class SubAgentBalanceService {
  constructor(private readonly prisma: PrismaService) {}

  formatMmk(value: Prisma.Decimal | string | number): string {
    return toDecimal(value).toFixed(2);
  }

  /**
   * Apply player payment to the owning agent's float (sub only).
   * Must run inside the same DB transaction as the payment approve.
   */
  async applyPlayerPayment(
    agentId: number | null | undefined,
    type: string,
    amountMmk: string | Prisma.Decimal,
    tx: Tx,
  ): Promise<{ applied: boolean; balanceMmk: string | null }> {
    if (agentId == null) return { applied: false, balanceMmk: null };

    const locked = await tx.$queryRaw<{ id: number; role: string; balance_mmk: Prisma.Decimal }[]>`
      SELECT id, role, balance_mmk FROM admin_users WHERE id = ${agentId} FOR UPDATE
    `;
    const row = locked[0];
    if (!row) throw new NotFoundException('Agent not found');
    if (row.role !== 'sub_agent') {
      return { applied: false, balanceMmk: null };
    }

    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    let next = toDecimal(row.balance_mmk);
    if (type === 'deposit') {
      if (next.lt(amount)) {
        throw new BadRequestException(
          `Sub-agent balance insufficient (have ${this.formatMmk(next)} MMK, need ${this.formatMmk(amount)} MMK)`,
        );
      }
      next = next.minus(amount);
    } else if (type === 'withdraw') {
      next = next.plus(amount);
    } else {
      throw new BadRequestException('Unknown payment type');
    }

    await tx.adminUser.update({
      where: { id: agentId },
      data: { balanceMmk: next },
    });

    return { applied: true, balanceMmk: this.formatMmk(next) };
  }

  async credit(
    subAgentId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    const locked = await db.$queryRaw<{ id: number; role: string; balance_mmk: Prisma.Decimal }[]>`
      SELECT id, role, balance_mmk FROM admin_users WHERE id = ${subAgentId} FOR UPDATE
    `;
    const row = locked[0];
    if (!row || row.role !== 'sub_agent') {
      throw new NotFoundException('Sub-agent not found');
    }
    const next = toDecimal(row.balance_mmk).plus(amount);
    await db.adminUser.update({
      where: { id: subAgentId },
      data: { balanceMmk: next },
    });
    return this.formatMmk(next);
  }

  async debit(
    subAgentId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    const locked = await db.$queryRaw<{ id: number; role: string; balance_mmk: Prisma.Decimal }[]>`
      SELECT id, role, balance_mmk FROM admin_users WHERE id = ${subAgentId} FOR UPDATE
    `;
    const row = locked[0];
    if (!row || row.role !== 'sub_agent') {
      throw new NotFoundException('Sub-agent not found');
    }
    const current = toDecimal(row.balance_mmk);
    if (current.lt(amount)) {
      throw new BadRequestException(
        `Sub-agent balance insufficient (have ${this.formatMmk(current)} MMK, need ${this.formatMmk(amount)} MMK)`,
      );
    }
    const next = current.minus(amount);
    await db.adminUser.update({
      where: { id: subAgentId },
      data: { balanceMmk: next },
    });
    return this.formatMmk(next);
  }
}
