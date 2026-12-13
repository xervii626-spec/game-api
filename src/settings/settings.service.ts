import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { formatMoney, toDecimal } from '../common/utils/money.util';

export const SETTING_MMK_PER_USD = 'mmk_per_usd';
export const SETTING_TELEGRAM_REGISTER_URL = 'telegram_register_url';
/** Stored value is MMK (legacy key name kept). */
export const SETTING_DAILY_LOGIN_BONUS_USD = 'daily_login_bonus_usd';
export const SETTING_DAILY_LOGIN_BONUS_USD_PENDING =
  'daily_login_bonus_usd_pending';
export const SETTING_DAILY_LOGIN_BONUS_PENDING_FROM =
  'daily_login_bonus_pending_from';
/** One-time flag: setting rows hold MMK, not USD. */
export const SETTING_DAILY_LOGIN_BONUS_IS_MMK = 'daily_login_bonus_is_mmk';
export const SETTING_BIG_WIN_THRESHOLD_MMK = 'big_win_threshold_mmk';
export const SETTING_DEPOSIT_FEE_PERCENT = 'deposit_fee_percent';
export const SETTING_WIN_FEE_PERCENT = 'win_fee_percent';
export const SETTING_WITHDRAW_FEE_PERCENT = 'withdraw_fee_percent';
const DEFAULT_DAILY_LOGIN_BONUS_MMK = '4500';
const DEFAULT_BIG_WIN_THRESHOLD_MMK = '100000';
const DEFAULT_FEE_PERCENT = '0.0000';

@Injectable()
export class SettingsService implements OnModuleInit {
  /** Short TTL — win path hits these often; invalidate on writes. */
  private static readonly CACHE_TTL_MS = 30_000;
  private rateCache: { value: string; expiresAt: number } | null = null;
  private feeCache: {
    deposit: string;
    win: string;
    withdraw: string;
    expiresAt: number;
  } | null = null;
  private thresholdCache: {
    minMmk: string;
    activeAsc: string[];
    expiresAt: number;
  } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private invalidateRateCache() {
    this.rateCache = null;
  }

  private invalidateFeeCache() {
    this.feeCache = null;
  }

  private invalidateThresholdCache() {
    this.thresholdCache = null;
  }

  async onModuleInit() {
    const existing = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_MMK_PER_USD },
    });
    if (!existing) {
      const fallback = String(this.config.get('mmkPerUsd') ?? '4500');
      await this.prisma.platformSetting.create({
        data: { key: SETTING_MMK_PER_USD, value: fallback },
      });
    }

    const tg = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_TELEGRAM_REGISTER_URL },
    });
    if (!tg) {
      const fromEnv = String(
        this.config.get('telegramRegisterUrl') ?? '',
      ).trim();
      await this.prisma.platformSetting.create({
        data: { key: SETTING_TELEGRAM_REGISTER_URL, value: fromEnv },
      });
    }

    await this.migrateDailyLoginBonusToMmk();
    const daily = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
    });
    if (!daily) {
      await this.prisma.platformSetting.create({
        data: {
          key: SETTING_DAILY_LOGIN_BONUS_USD,
          value: DEFAULT_DAILY_LOGIN_BONUS_MMK,
        },
      });
      await this.prisma.platformSetting.upsert({
        where: { key: SETTING_DAILY_LOGIN_BONUS_IS_MMK },
        create: { key: SETTING_DAILY_LOGIN_BONUS_IS_MMK, value: '1' },
        update: { value: '1' },
      });
    }

    const bigWin = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_BIG_WIN_THRESHOLD_MMK },
    });
    if (!bigWin) {
      await this.prisma.platformSetting.create({
        data: {
          key: SETTING_BIG_WIN_THRESHOLD_MMK,
          value: DEFAULT_BIG_WIN_THRESHOLD_MMK,
        },
      });
    }

    await this.ensureBigWinThresholdRows();

    for (const key of [
      SETTING_DEPOSIT_FEE_PERCENT,
      SETTING_WIN_FEE_PERCENT,
      SETTING_WITHDRAW_FEE_PERCENT,
    ]) {
      const row = await this.prisma.platformSetting.findUnique({ where: { key } });
      if (!row) {
        await this.prisma.platformSetting.create({
          data: { key, value: DEFAULT_FEE_PERCENT },
        });
      }
    }
  }

  async getFeePercents(): Promise<{
    depositFeePercent: string;
    winFeePercent: string;
    withdrawFeePercent: string;
  }> {
    const now = Date.now();
    if (this.feeCache && this.feeCache.expiresAt > now) {
      return {
        depositFeePercent: this.feeCache.deposit,
        winFeePercent: this.feeCache.win,
        withdrawFeePercent: this.feeCache.withdraw,
      };
    }
    const [deposit, win, withdraw] = await Promise.all([
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DEPOSIT_FEE_PERCENT },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_WIN_FEE_PERCENT },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_WITHDRAW_FEE_PERCENT },
      }),
    ]);
    const depositFeePercent = this.formatFeePercent(
      formatMoney(toDecimal(deposit?.value ?? DEFAULT_FEE_PERCENT)),
    );
    const winFeePercent = this.formatFeePercent(
      formatMoney(toDecimal(win?.value ?? DEFAULT_FEE_PERCENT)),
    );
    const withdrawFeePercent = this.formatFeePercent(
      formatMoney(toDecimal(withdraw?.value ?? DEFAULT_FEE_PERCENT)),
    );
    this.feeCache = {
      deposit: depositFeePercent,
      win: winFeePercent,
      withdraw: withdrawFeePercent,
      expiresAt: now + SettingsService.CACHE_TTL_MS,
    };
    return { depositFeePercent, winFeePercent, withdrawFeePercent };
  }

  async setFeePercents(input: {
    depositFeePercent?: string;
    winFeePercent?: string;
    withdrawFeePercent?: string;
  }) {
    const updates: Array<{ key: string; value: string }> = [];
    if (input.depositFeePercent != null) {
      const v = formatMoney(toDecimal(input.depositFeePercent));
      if (toDecimal(v).lt(0) || toDecimal(v).gt(100)) {
        throw new BadRequestException('depositFeePercent must be 0–100');
      }
      updates.push({ key: SETTING_DEPOSIT_FEE_PERCENT, value: v });
    }
    if (input.winFeePercent != null) {
      const v = formatMoney(toDecimal(input.winFeePercent));
      if (toDecimal(v).lt(0) || toDecimal(v).gt(100)) {
        throw new BadRequestException('winFeePercent must be 0–100');
      }
      updates.push({ key: SETTING_WIN_FEE_PERCENT, value: v });
    }
    if (input.withdrawFeePercent != null) {
      const v = formatMoney(toDecimal(input.withdrawFeePercent));
      if (toDecimal(v).lt(0) || toDecimal(v).gt(100)) {
        throw new BadRequestException('withdrawFeePercent must be 0–100');
      }
      updates.push({ key: SETTING_WITHDRAW_FEE_PERCENT, value: v });
    }
    for (const u of updates) {
      await this.prisma.platformSetting.upsert({
        where: { key: u.key },
        create: { key: u.key, value: u.value },
        update: { value: u.value },
      });
    }
    this.invalidateFeeCache();
    return this.getFeePercents();
  }

  /** Seed thresholds table from legacy platform setting if empty. */
  private async ensureBigWinThresholdRows() {
    const count = await this.prisma.bigWinThreshold.count();
    if (count > 0) return;
    const legacy = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_BIG_WIN_THRESHOLD_MMK },
    });
    const amount = toDecimal(
      legacy?.value ?? DEFAULT_BIG_WIN_THRESHOLD_MMK,
    ).toFixed(2);
    await this.prisma.bigWinThreshold.create({
      data: {
        amountMmk: new Prisma.Decimal(amount),
        label: 'Default',
        isActive: true,
      },
    });
  }

  /** MMK amount for 1 USD */
  async getMmkPerUsd(): Promise<string> {
    const now = Date.now();
    if (this.rateCache && this.rateCache.expiresAt > now) {
      return this.rateCache.value;
    }
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_MMK_PER_USD },
    });
    const raw = row?.value ?? String(this.config.get('mmkPerUsd') ?? '4500');
    const value = formatMoney(toDecimal(raw));
    this.rateCache = {
      value,
      expiresAt: now + SettingsService.CACHE_TTL_MS,
    };
    return value;
  }

  async setMmkPerUsd(rate: string) {
    const value = formatMoney(toDecimal(rate));
    if (toDecimal(value).lte(0)) {
      throw new Error('Rate must be positive');
    }
    await this.prisma.platformSetting.upsert({
      where: { key: SETTING_MMK_PER_USD },
      create: { key: SETTING_MMK_PER_USD, value },
      update: { value },
    });
    this.invalidateRateCache();
    return { key: SETTING_MMK_PER_USD, mmkPerUsd: value };
  }

  /** MMK → USD (wallet currency) */
  mmkToUsd(amountMmk: string | number, rate: string | number): string {
    return formatMoney(toDecimal(amountMmk).div(toDecimal(rate)));
  }

  /** USD → MMK (display) */
  usdToMmk(amountUsd: string | number, rate: string | number): string {
    return toDecimal(amountUsd).mul(toDecimal(rate)).toFixed(2);
  }

  async getTelegramRegisterUrl(): Promise<string> {
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_TELEGRAM_REGISTER_URL },
    });
    return (row?.value ?? '').trim();
  }

  async setTelegramRegisterUrl(url: string) {
    const value = url.trim();
    if (!/^https:\/\/(t\.me|telegram\.me)\//i.test(value)) {
      throw new BadRequestException(
        'URL must be an https://t.me/… or https://telegram.me/… link',
      );
    }
    await this.prisma.platformSetting.upsert({
      where: { key: SETTING_TELEGRAM_REGISTER_URL },
      create: { key: SETTING_TELEGRAM_REGISTER_URL, value },
      update: { value },
    });
    return {
      key: SETTING_TELEGRAM_REGISTER_URL,
      telegramRegisterUrl: value,
    };
  }

  /** Public bundle for login / marketing screens (no secrets). */
  async getPublicSettings() {
    const fees = await this.getFeePercents();
    return {
      telegramRegisterUrl: await this.getTelegramRegisterUrl(),
      bigWinThresholdMmk: await this.getBigWinThresholdMmk(),
      depositFeePercent: fees.depositFeePercent,
      withdrawFeePercent: fees.withdrawFeePercent,
      winFeePercent: fees.winFeePercent,
    };
  }

  /** Asia/Yangon calendar YYYY-MM-DD */
  yangonDateKey(d = new Date()): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Yangon',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }

  /** Next Yangon calendar day after `fromKey` (YYYY-MM-DD). */
  nextYangonDateKey(fromKey: string): string {
    const [y, m, d] = fromKey.split('-').map(Number);
    const utc = new Date(Date.UTC(y!, m! - 1, d!, 12, 0, 0));
    utc.setUTCDate(utc.getUTCDate() + 1);
    return utc.toISOString().slice(0, 10);
  }

  /** Active MMK amount for claims today (promotes pending if due). */
  async getDailyLoginBonusMmk(): Promise<string> {
    await this.promoteDailyLoginBonusIfDue();
    const row = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
    });
    return this.formatMmkAmount(row?.value ?? DEFAULT_DAILY_LOGIN_BONUS_MMK);
  }

  /** Wallet credit = MMK ÷ current rate. */
  async getDailyLoginBonusUsd(): Promise<string> {
    const mmk = await this.getDailyLoginBonusMmk();
    const rate = await this.getMmkPerUsd();
    return this.mmkToUsd(mmk, rate);
  }

  async getDailyLoginBonusAdmin() {
    await this.promoteDailyLoginBonusIfDue();
    const [active, pending, pendingFrom] = await Promise.all([
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_PENDING_FROM },
      }),
    ]);
    const dailyLoginBonusMmk = this.formatMmkAmount(
      active?.value ?? DEFAULT_DAILY_LOGIN_BONUS_MMK,
    );
    const pendingMmk = pending?.value
      ? this.formatMmkAmount(pending.value)
      : null;
    return {
      dailyLoginBonusMmk,
      pendingDailyLoginBonusMmk: pendingMmk,
      pendingFrom: pendingFrom?.value ?? null,
      appliesNextYangonDay: Boolean(pendingMmk && pendingFrom?.value),
      timezone: 'Asia/Yangon',
    };
  }

  /** Whole MMK for admin inputs when .00 */
  private formatMmkAmount(mmk: string): string {
    const d = toDecimal(mmk);
    return d.equals(d.trunc()) ? d.toFixed(0) : d.toFixed(2);
  }

  /** Fee % without trailing zeros (1 not 1.0000) */
  private formatFeePercent(value: string): string {
    const d = toDecimal(value);
    if (d.equals(d.trunc())) return d.toFixed(0);
    return d.toFixed(4).replace(/\.?0+$/, '');
  }

  /** One-time: convert legacy USD-stored daily login values to MMK. */
  private async migrateDailyLoginBonusToMmk() {
    const flag = await this.prisma.platformSetting.findUnique({
      where: { key: SETTING_DAILY_LOGIN_BONUS_IS_MMK },
    });
    if (flag?.value === '1') return;

    const rate = await this.getMmkPerUsd();
    const [active, pending] = await Promise.all([
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING },
      }),
    ]);

    const ops = [];
    if (active?.value) {
      const mmk = this.formatMmkAmount(this.usdToMmk(active.value, rate));
      ops.push(
        this.prisma.platformSetting.update({
          where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
          data: { value: mmk },
        }),
      );
    }
    if (pending?.value) {
      const mmk = this.formatMmkAmount(this.usdToMmk(pending.value, rate));
      ops.push(
        this.prisma.platformSetting.update({
          where: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING },
          data: { value: mmk },
        }),
      );
    }
    ops.push(
      this.prisma.platformSetting.upsert({
        where: { key: SETTING_DAILY_LOGIN_BONUS_IS_MMK },
        create: { key: SETTING_DAILY_LOGIN_BONUS_IS_MMK, value: '1' },
        update: { value: '1' },
      }),
    );
    await this.prisma.$transaction(ops);
  }

  private async promoteDailyLoginBonusIfDue() {
    const today = this.yangonDateKey();
    const [pending, pendingFrom] = await Promise.all([
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING },
      }),
      this.prisma.platformSetting.findUnique({
        where: { key: SETTING_DAILY_LOGIN_BONUS_PENDING_FROM },
      }),
    ]);
    if (!pending?.value || !pendingFrom?.value) return;
    if (pendingFrom.value > today) return;

    const value = this.formatMmkAmount(pending.value);
    await this.prisma.$transaction([
      this.prisma.platformSetting.upsert({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD },
        create: { key: SETTING_DAILY_LOGIN_BONUS_USD, value },
        update: { value },
      }),
      this.prisma.platformSetting.deleteMany({
        where: {
          key: {
            in: [
              SETTING_DAILY_LOGIN_BONUS_USD_PENDING,
              SETTING_DAILY_LOGIN_BONUS_PENDING_FROM,
            ],
          },
        },
      }),
    ]);
  }

  /** Schedule MMK amount for next Yangon day (stored as MMK). */
  async setDailyLoginBonusMmk(amountMmk: string) {
    const mmk = toDecimal(amountMmk);
    if (mmk.lte(0)) {
      throw new BadRequestException('Daily login bonus must be greater than 0');
    }
    const value = this.formatMmkAmount(mmk.toString());
    const today = this.yangonDateKey();
    const pendingFrom = this.nextYangonDateKey(today);

    await this.prisma.$transaction([
      this.prisma.platformSetting.upsert({
        where: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING },
        create: { key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING, value },
        update: { value },
      }),
      this.prisma.platformSetting.upsert({
        where: { key: SETTING_DAILY_LOGIN_BONUS_PENDING_FROM },
        create: {
          key: SETTING_DAILY_LOGIN_BONUS_PENDING_FROM,
          value: pendingFrom,
        },
        update: { value: pendingFrom },
      }),
    ]);

    const active = await this.getDailyLoginBonusMmk();
    return {
      key: SETTING_DAILY_LOGIN_BONUS_USD_PENDING,
      dailyLoginBonusMmk: active,
      pendingDailyLoginBonusMmk: value,
      pendingFrom,
      appliesNextYangonDay: true,
      timezone: 'Asia/Yangon',
    };
  }

  /**
   * Lowest active threshold — wins at/above this fire big-win events.
   * Falls back to legacy setting / default if no active rows.
   */
  async getBigWinThresholdMmk(): Promise<string> {
    const snap = await this.getActiveThresholdSnapshot();
    return snap.minMmk;
  }

  /** Highest active threshold that this win amount meets (for display). */
  async matchBigWinThresholdMmk(amountMmk: string): Promise<string | null> {
    const amt = toDecimal(amountMmk);
    if (amt.lte(0)) return null;
    const snap = await this.getActiveThresholdSnapshot();
    let matched: string | null = null;
    for (const t of snap.activeAsc) {
      if (amt.gte(toDecimal(t))) matched = t;
      else break;
    }
    return matched;
  }

  /** Cached active thresholds (asc) + min — used on every RGS win check. */
  private async getActiveThresholdSnapshot(): Promise<{
    minMmk: string;
    activeAsc: string[];
  }> {
    const now = Date.now();
    if (this.thresholdCache && this.thresholdCache.expiresAt > now) {
      return {
        minMmk: this.thresholdCache.minMmk,
        activeAsc: this.thresholdCache.activeAsc,
      };
    }

    const rows = await this.prisma.bigWinThreshold.findMany({
      where: { isActive: true },
      orderBy: { amountMmk: 'asc' },
      select: { amountMmk: true },
    });
    let activeAsc = rows.map((r) =>
      toDecimal(r.amountMmk.toString()).toFixed(2),
    );
    if (activeAsc.length === 0) {
      const row = await this.prisma.platformSetting.findUnique({
        where: { key: SETTING_BIG_WIN_THRESHOLD_MMK },
      });
      const legacy = toDecimal(
        row?.value ?? DEFAULT_BIG_WIN_THRESHOLD_MMK,
      ).toFixed(2);
      activeAsc = [legacy];
    }
    const minMmk = activeAsc[0];
    this.thresholdCache = {
      minMmk,
      activeAsc,
      expiresAt: now + SettingsService.CACHE_TTL_MS,
    };
    return { minMmk, activeAsc };
  }

  async listBigWinThresholds() {
    const items = await this.prisma.bigWinThreshold.findMany({
      orderBy: { amountMmk: 'asc' },
    });
    const effective = await this.getBigWinThresholdMmk();
    return {
      effectiveThresholdMmk: effective,
      items: items.map((r) => this.serializeThreshold(r)),
    };
  }

  async createBigWinThreshold(amountMmk: string, label?: string) {
    const value = toDecimal(amountMmk).toFixed(2);
    if (toDecimal(value).lte(0)) {
      throw new BadRequestException('Amount must be greater than 0');
    }
    try {
      const row = await this.prisma.bigWinThreshold.create({
        data: {
          amountMmk: new Prisma.Decimal(value),
          label: label?.trim() || null,
          isActive: true,
        },
      });
      this.invalidateThresholdCache();
      await this.syncLegacyBigWinSetting();
      return this.serializeThreshold(row);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BadRequestException('This MMK amount already exists');
      }
      throw e;
    }
  }

  async updateBigWinThreshold(
    id: number,
    data: { amountMmk?: string; label?: string | null; isActive?: boolean },
  ) {
    const existing = await this.prisma.bigWinThreshold.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Threshold not found');

    let amountMmk: Prisma.Decimal | undefined;
    if (data.amountMmk !== undefined) {
      const value = toDecimal(data.amountMmk).toFixed(2);
      if (toDecimal(value).lte(0)) {
        throw new BadRequestException('Amount must be greater than 0');
      }
      amountMmk = new Prisma.Decimal(value);
    }

    if (data.isActive === false) {
      const activeCount = await this.prisma.bigWinThreshold.count({
        where: { isActive: true },
      });
      if (activeCount <= 1 && existing.isActive) {
        throw new BadRequestException(
          'Keep at least one active big-win threshold',
        );
      }
    }

    try {
      const row = await this.prisma.bigWinThreshold.update({
        where: { id },
        data: {
          ...(amountMmk !== undefined ? { amountMmk } : {}),
          ...(data.label !== undefined
            ? { label: data.label?.trim() || null }
            : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
        },
      });
      this.invalidateThresholdCache();
      await this.syncLegacyBigWinSetting();
      return this.serializeThreshold(row);
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BadRequestException('This MMK amount already exists');
      }
      throw e;
    }
  }

  async deleteBigWinThreshold(id: number) {
    const existing = await this.prisma.bigWinThreshold.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Threshold not found');

    const total = await this.prisma.bigWinThreshold.count();
    if (total <= 1) {
      throw new BadRequestException('Keep at least one big-win threshold');
    }

    await this.prisma.bigWinThreshold.delete({ where: { id } });
    this.invalidateThresholdCache();
    await this.syncLegacyBigWinSetting();
    return { ok: true };
  }

  /** Legacy single-value setter — upserts as an active threshold row. */
  async setBigWinThresholdMmk(amount: string) {
    const value = toDecimal(amount).toFixed(2);
    if (toDecimal(value).lte(0)) {
      throw new BadRequestException('Big win threshold must be greater than 0');
    }
    const existing = await this.prisma.bigWinThreshold.findUnique({
      where: { amountMmk: new Prisma.Decimal(value) },
    });
    if (existing) {
      await this.prisma.bigWinThreshold.update({
        where: { id: existing.id },
        data: { isActive: true },
      });
    } else {
      await this.prisma.bigWinThreshold.create({
        data: {
          amountMmk: new Prisma.Decimal(value),
          label: null,
          isActive: true,
        },
      });
    }
    this.invalidateThresholdCache();
    await this.syncLegacyBigWinSetting();
    return {
      key: SETTING_BIG_WIN_THRESHOLD_MMK,
      bigWinThresholdMmk: await this.getBigWinThresholdMmk(),
    };
  }

  private async syncLegacyBigWinSetting() {
    const effective = await this.getBigWinThresholdMmk();
    await this.prisma.platformSetting.upsert({
      where: { key: SETTING_BIG_WIN_THRESHOLD_MMK },
      create: { key: SETTING_BIG_WIN_THRESHOLD_MMK, value: effective },
      update: { value: effective },
    });
  }

  private serializeThreshold(r: {
    id: number;
    amountMmk: Prisma.Decimal;
    label: string | null;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: r.id,
      amountMmk: toDecimal(r.amountMmk.toString()).toFixed(2),
      label: r.label,
      isActive: r.isActive,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }
}
