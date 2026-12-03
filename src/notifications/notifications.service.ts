import {
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

type NotificationClient = {
  playerNotification: Prisma.TransactionClient['playerNotification'];
};

/** "45000.00" → "45,000" */
function formatMmk(amount: string): string {
  const [intPart, decPart] = amount.split('.');
  const grouped = (intPart ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const dec = decPart && !/^0+$/.test(decPart) ? `.${decPart}` : '';
  return `${grouped}${dec}`;
}

/**
 * In-app player notifications. Created at the moment a server event
 * happens (payment approved/rejected, ...); the client just refetches
 * this list when an event/foreground signal tells it to. No polling.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(playerId: number, limit = 20) {
    const take = Math.min(Math.max(limit, 1), 50);
    const [rows, unreadCount] = await Promise.all([
      this.prisma.playerNotification.findMany({
        where: { playerId },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.playerNotification.count({
        where: { playerId, readAt: null },
      }),
    ]);
    return {
      unreadCount,
      items: rows.map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        body: r.body,
        refType: r.refType,
        refId: r.refId,
        readAt: r.readAt,
        createdAt: r.createdAt,
      })),
    };
  }

  async markRead(playerId: number, id: number) {
    const row = await this.prisma.playerNotification.findUnique({
      where: { id },
    });
    if (!row || row.playerId !== playerId) {
      throw new NotFoundException('Notification not found');
    }
    if (!row.readAt) {
      await this.prisma.playerNotification.update({
        where: { id },
        data: { readAt: new Date() },
      });
    }
    return { ok: true, id };
  }

  async markAllRead(playerId: number) {
    const result = await this.prisma.playerNotification.updateMany({
      where: { playerId, readAt: null },
      data: { readAt: new Date() },
    });
    return { ok: true, updated: result.count };
  }

  /** Payment approve/reject result for one player (in-app only, no push). */
  async createPaymentNotification(
    opts: {
      playerId: number;
      paymentType: string; // deposit | withdraw
      action: 'approved' | 'rejected';
      amountMmk: string;
      refType: 'payment_request' | 'agent_payment_request';
      refId: number;
      note?: string | null;
    },
    client?: NotificationClient,
  ) {
    const db = client ?? this.prisma;
    const kind = opts.paymentType === 'withdraw' ? 'Withdraw' : 'Deposit';
    const amount = formatMmk(opts.amountMmk);
    const note = opts.note?.trim();
    await db.playerNotification.create({
      data: {
        playerId: opts.playerId,
        type: 'payment',
        title: `${kind} ${opts.action}`,
        body:
          `Your ${kind.toLowerCase()} of ${amount} MMK has been ${opts.action}.` +
          (note ? ` Note: ${note}` : ''),
        refType: opts.refType,
        refId: opts.refId,
      },
    });
  }
}
