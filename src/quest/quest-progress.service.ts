import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { formatMoney, toDecimal } from '../common/utils/money.util';

export const GOAL_BET = 'bet';
export const GOAL_WIN = 'win';
export const GOAL_DEPOSIT = 'deposit';
export const GOAL_LOGIN = 'login';

export const MONEY_GOALS = [GOAL_BET, GOAL_WIN, GOAL_DEPOSIT] as const;
export const LOGIN_PERIOD_KEY = 'streak';

/** Prisma-only progress updates (no wallet import — avoids cycles). */
@Injectable()
export class QuestProgressService {
  private readonly log = new Logger(QuestProgressService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** After RGS bet (withdraw). amount is USD wallet units. */
  async onBet(playerId: number, amountUsd: string | number): Promise<void> {
    await this.onMoneyUsd(playerId, GOAL_BET, amountUsd);
  }

  /** After RGS win (deposit callback). amount is USD wallet units. */
  async onWin(playerId: number, amountUsd: string | number): Promise<void> {
    await this.onMoneyUsd(playerId, GOAL_WIN, amountUsd);
  }

  /** After player cash deposit approved. amount is MMK. */
  async onDepositMmk(
    playerId: number,
    amountMmk: string | number,
  ): Promise<void> {
    await this.applyMoneyGoal(playerId, GOAL_DEPOSIT, amountMmk);
  }

  /** After successful site login (once per Yangon day for streak). */
  async onLogin(playerId: number): Promise<void> {
    try {
      const today = this.settings.yangonDateKey();
      const quests = await this.prisma.quest.findMany({
        where: { isActive: true, goalType: GOAL_LOGIN },
        select: { id: true, targetValue: true },
      });
      if (!quests.length) return;

      for (const q of quests) {
        await this.prisma.$transaction(async (tx) => {
          const existing = await tx.questProgress.findUnique({
            where: {
              playerId_questId_periodKey: {
                playerId,
                questId: q.id,
                periodKey: LOGIN_PERIOD_KEY,
              },
            },
          });

          // Already claimed this cycle and waiting reset handling below
          if (existing?.status === 'claimable') {
            // keep claimable; still allow lastEventDate update only if same day
            if (existing.lastEventDate === today) return;
          }

          if (existing?.lastEventDate === today) {
            // already counted today
            return;
          }

          const yesterday = this.yesterdayKey(today);
          let streak = toDecimal(1);

          if (existing?.lastEventDate === yesterday) {
            // continue streak (ignore if already claimed — start fresh after claim)
            if (existing.status !== 'claimed') {
              streak = toDecimal(existing.progressValue.toString()).plus(1);
            }
          } else if (
            existing &&
            existing.status !== 'claimed' &&
            existing.lastEventDate &&
            existing.lastEventDate !== yesterday
          ) {
            // missed a day → reset to 1
            streak = toDecimal(1);
          }

          // If previously claimed, start a new cycle at 1
          if (existing?.status === 'claimed') {
            streak = toDecimal(1);
          }

          const target = toDecimal(q.targetValue.toString());
          const capped = streak.gte(target) ? target : streak;
          const status = capped.gte(target) ? 'claimable' : 'active';

          if (existing) {
            await tx.questProgress.update({
              where: { id: existing.id },
              data: {
                progressValue: new Prisma.Decimal(formatMoney(capped)),
                lastEventDate: today,
                status,
                claimedAt: status === 'active' ? null : existing.claimedAt,
                ledgerId: status === 'active' ? null : existing.ledgerId,
              },
            });
          } else {
            await tx.questProgress.create({
              data: {
                playerId,
                questId: q.id,
                periodKey: LOGIN_PERIOD_KEY,
                progressValue: new Prisma.Decimal(formatMoney(capped)),
                lastEventDate: today,
                status,
              },
            });
          }
        });
      }
    } catch (e) {
      this.log.warn(
        `Login quest progress failed for player ${playerId}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  private async onMoneyUsd(
    playerId: number,
    goalType: string,
    amountUsd: string | number,
  ) {
    try {
      const usd = toDecimal(amountUsd);
      if (usd.lte(0)) return;
      const rate = await this.settings.getMmkPerUsd();
      const mmk = this.settings.usdToMmk(formatMoney(usd), rate);
      await this.applyMoneyGoal(playerId, goalType, mmk);
    } catch (e) {
      this.log.warn(
        `Quest ${goalType} (usd) failed for player ${playerId}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  /**
   * Daily money goals: progress caps at target (1000 bet → one reward, not 2x for 2000).
   * periodKey = Yangon today.
   */
  private async applyMoneyGoal(
    playerId: number,
    goalType: string,
    amountMmk: string | number,
  ): Promise<void> {
    try {
      const delta = toDecimal(amountMmk);
      if (delta.lte(0)) return;

      const today = this.settings.yangonDateKey();
      const quests = await this.prisma.quest.findMany({
        where: { isActive: true, goalType },
        select: { id: true, targetValue: true },
      });
      if (!quests.length) return;

      for (const q of quests) {
        await this.prisma.$transaction(async (tx) => {
          const existing = await tx.questProgress.findUnique({
            where: {
              playerId_questId_periodKey: {
                playerId,
                questId: q.id,
                periodKey: today,
              },
            },
          });

          // Already claimed today — no more reward this day
          if (existing?.status === 'claimed') return;

          const target = toDecimal(q.targetValue.toString());
          const current = toDecimal(existing?.progressValue?.toString() ?? '0');

          // Cap at target so overshoot does not multiply rewards
          if (current.gte(target)) {
            if (existing && existing.status !== 'claimable') {
              await tx.questProgress.update({
                where: { id: existing.id },
                data: { status: 'claimable' },
              });
            }
            return;
          }

          const nextRaw = current.plus(delta);
          const next = nextRaw.gte(target) ? target : nextRaw;
          const status = next.gte(target) ? 'claimable' : 'active';

          if (existing) {
            await tx.questProgress.update({
              where: { id: existing.id },
              data: {
                progressValue: new Prisma.Decimal(formatMoney(next)),
                status,
              },
            });
          } else {
            await tx.questProgress.create({
              data: {
                playerId,
                questId: q.id,
                periodKey: today,
                progressValue: new Prisma.Decimal(formatMoney(next)),
                status,
              },
            });
          }
        });
      }
    } catch (e) {
      this.log.warn(
        `Quest ${goalType} failed for player ${playerId}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  private yesterdayKey(today: string): string {
    const [y, m, d] = today.split('-').map(Number);
    const utc = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
    utc.setUTCDate(utc.getUTCDate() - 1);
    return utc.toISOString().slice(0, 10);
  }
}
