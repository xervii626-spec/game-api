import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { toDecimal } from '../common/utils/money.util';

type Tx = Prisma.TransactionClient;

type LockedAgent = {
  id: number;
  role: string;
  balance_mmk: Prisma.Decimal;
};

/**
 * Agent float credit in MMK (master + sub).
 * Player payments: method does not matter — only MMK amount.
 * - Deposit approve → debit owning agent float
 * - Withdraw approve → credit owning agent float
 * - Master funds subs by transferring from master float
 * - Admin credits/debits master float directly
 */
@Injectable()
export class SubAgentBalanceService {
  constructor(private readonly prisma: PrismaService) {}

  formatMmk(value: Prisma.Decimal | string | number): string {
    return toDecimal(value).toFixed(2);
  }

  /**
   * Apply player payment to the owning agent's float (master or sub).
   * Amount-only — payment method is ignored.
   * Must run inside the same DB transaction as the payment approve.
   */
  async applyPlayerPayment(
    agentId: number | null | undefined,
    type: string,
    amountMmk: string | Prisma.Decimal,
    tx: Tx,
  ): Promise<{ applied: boolean; balanceMmk: string | null }> {
    if (agentId == null) return { applied: false, balanceMmk: null };

    const row = await this.lockAgent(agentId, tx);
    if (row.role !== 'sub_agent' && row.role !== 'master_agent') {
      return { applied: false, balanceMmk: null };
    }

    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    const label = row.role === 'master_agent' ? 'Master-agent' : 'Sub-agent';
    let next = toDecimal(row.balance_mmk);
    if (type === 'deposit') {
      if (next.lt(amount)) {
        throw new BadRequestException(
          `${label} balance insufficient (have ${this.formatMmk(next)} MMK, need ${this.formatMmk(amount)} MMK)`,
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
    return this.creditRole(subAgentId, amountMmk, 'sub_agent', tx);
  }

  async debit(
    subAgentId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<string> {
    return this.debitRole(subAgentId, amountMmk, 'sub_agent', tx);
  }

  async creditMaster(
    masterId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<string> {
    return this.creditRole(masterId, amountMmk, 'master_agent', tx);
  }

  async debitMaster(
    masterId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<string> {
    return this.debitRole(masterId, amountMmk, 'master_agent', tx);
  }

  private async creditRole(
    agentId: number,
    amountMmk: string | Prisma.Decimal,
    expectedRole: 'sub_agent' | 'master_agent',
    tx?: Tx,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    const row = await this.lockAgent(agentId, db);
    if (row.role !== expectedRole) {
      throw new NotFoundException(
        expectedRole === 'master_agent'
          ? 'Master agent not found'
          : 'Sub-agent not found',
      );
    }
    const next = toDecimal(row.balance_mmk).plus(amount);
    await db.adminUser.update({
      where: { id: agentId },
      data: { balanceMmk: next },
    });
    return this.formatMmk(next);
  }

  private async debitRole(
    agentId: number,
    amountMmk: string | Prisma.Decimal,
    expectedRole: 'sub_agent' | 'master_agent',
    tx?: Tx,
  ): Promise<string> {
    const db = tx ?? this.prisma;
    const amount = toDecimal(amountMmk);
    if (amount.lte(0)) {
      throw new BadRequestException('Amount must be positive');
    }

    const row = await this.lockAgent(agentId, db);
    if (row.role !== expectedRole) {
      throw new NotFoundException(
        expectedRole === 'master_agent'
          ? 'Master agent not found'
          : 'Sub-agent not found',
      );
    }
    const current = toDecimal(row.balance_mmk);
    if (current.lt(amount)) {
      const label =
        expectedRole === 'master_agent' ? 'Master-agent' : 'Sub-agent';
      throw new BadRequestException(
        `${label} balance insufficient (have ${this.formatMmk(current)} MMK, need ${this.formatMmk(amount)} MMK)`,
      );
    }
    const next = current.minus(amount);
    await db.adminUser.update({
      where: { id: agentId },
      data: { balanceMmk: next },
    });
    return this.formatMmk(next);
  }

  /** Move float from master → sub (same txn). */
  async transferMasterToSub(
    masterId: number,
    subAgentId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<{ masterBalanceMmk: string; subBalanceMmk: string }> {
    const run = async (db: Tx) => {
      const amount = toDecimal(amountMmk);
      if (amount.lte(0)) {
        throw new BadRequestException('Amount must be positive');
      }

      // Lock lower id first to avoid deadlocks.
      const firstId = Math.min(masterId, subAgentId);
      const secondId = Math.max(masterId, subAgentId);
      await this.lockAgent(firstId, db);
      await this.lockAgent(secondId, db);

      const master = await db.adminUser.findUnique({ where: { id: masterId } });
      const sub = await db.adminUser.findUnique({ where: { id: subAgentId } });
      if (!master || master.role !== 'master_agent') {
        throw new NotFoundException('Master agent not found');
      }
      if (!sub || sub.role !== 'sub_agent') {
        throw new NotFoundException('Sub-agent not found');
      }
      if (sub.parentId !== masterId) {
        throw new BadRequestException('Sub-agent does not belong to this master');
      }

      const masterBal = toDecimal(master.balanceMmk);
      if (masterBal.lt(amount)) {
        throw new BadRequestException(
          `Master-agent balance insufficient (have ${this.formatMmk(masterBal)} MMK, need ${this.formatMmk(amount)} MMK)`,
        );
      }

      const nextMaster = masterBal.minus(amount);
      const nextSub = toDecimal(sub.balanceMmk).plus(amount);
      await db.adminUser.update({
        where: { id: masterId },
        data: { balanceMmk: nextMaster },
      });
      await db.adminUser.update({
        where: { id: subAgentId },
        data: { balanceMmk: nextSub },
      });

      return {
        masterBalanceMmk: this.formatMmk(nextMaster),
        subBalanceMmk: this.formatMmk(nextSub),
      };
    };

    if (tx) return run(tx);
    return this.prisma.$transaction((inner) => run(inner));
  }

  /** Claw back float from sub → master (same txn). */
  async transferSubToMaster(
    masterId: number,
    subAgentId: number,
    amountMmk: string | Prisma.Decimal,
    tx?: Tx,
  ): Promise<{ masterBalanceMmk: string; subBalanceMmk: string }> {
    const run = async (db: Tx) => {
      const amount = toDecimal(amountMmk);
      if (amount.lte(0)) {
        throw new BadRequestException('Amount must be positive');
      }

      const firstId = Math.min(masterId, subAgentId);
      const secondId = Math.max(masterId, subAgentId);
      await this.lockAgent(firstId, db);
      await this.lockAgent(secondId, db);

      const master = await db.adminUser.findUnique({ where: { id: masterId } });
      const sub = await db.adminUser.findUnique({ where: { id: subAgentId } });
      if (!master || master.role !== 'master_agent') {
        throw new NotFoundException('Master agent not found');
      }
      if (!sub || sub.role !== 'sub_agent') {
        throw new NotFoundException('Sub-agent not found');
      }
      if (sub.parentId !== masterId) {
        throw new BadRequestException('Sub-agent does not belong to this master');
      }

      const subBal = toDecimal(sub.balanceMmk);
      if (subBal.lt(amount)) {
        throw new BadRequestException(
          `Sub-agent balance insufficient (have ${this.formatMmk(subBal)} MMK, need ${this.formatMmk(amount)} MMK)`,
        );
      }

      const nextSub = subBal.minus(amount);
      const nextMaster = toDecimal(master.balanceMmk).plus(amount);
      await db.adminUser.update({
        where: { id: subAgentId },
        data: { balanceMmk: nextSub },
      });
      await db.adminUser.update({
        where: { id: masterId },
        data: { balanceMmk: nextMaster },
      });

      return {
        masterBalanceMmk: this.formatMmk(nextMaster),
        subBalanceMmk: this.formatMmk(nextSub),
      };
    };

    if (tx) return run(tx);
    return this.prisma.$transaction((inner) => run(inner));
  }

  private async lockAgent(
    agentId: number,
    db: Tx | PrismaService,
  ): Promise<LockedAgent> {
    const locked = await db.$queryRaw<LockedAgent[]>`
      SELECT id, role, balance_mmk FROM admin_users WHERE id = ${agentId} FOR UPDATE
    `;
    const row = locked[0];
    if (!row) throw new NotFoundException('Agent not found');
    return row;
  }
}
