import {
  BadRequestException,
  Inject,
  Injectable,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { SessionsService } from '../sessions/sessions.service';
import { AuditService } from '../audit/audit.service';
import { WalletBalanceService } from './wallet-balance.service';
import { AuthenticateDto } from './dto/authenticate.dto';
import { GetBalanceDto } from './dto/get-balance.dto';
import { WithdrawDto } from './dto/withdraw.dto';
import { DepositDto } from './dto/deposit.dto';
import { WithdrawAndDepositDto } from './dto/withdraw-and-deposit.dto';
import { RollbackDto } from './dto/rollback.dto';
import { RgsError, rgsFail, rgsOk } from './rgs-response';
import { RgsCurrencyService } from './rgs-currency';
import { formatMoney, toDecimal } from '../common/utils/money.util';
import { AdminEventsService } from '../admin-events/admin-events.service';
import { AgentEventsService } from '../agent/agent-events.service';
import { QuestProgressService } from '../quest/quest-progress.service';
import { BigWinService } from '../big-win/big-win.service';
import { LeaderboardService } from '../leaderboard/leaderboard.service';
import { SettingsService } from '../settings/settings.service';
import { SummaryService } from '../summary/summary.service';
import { calcWinFee } from '../summary/fee.util';
import { yangonDateKey } from '../leaderboard/leaderboard-period';

@Injectable()
export class WalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly sessions: SessionsService,
    private readonly balances: WalletBalanceService,
    private readonly audit: AuditService,
    private readonly rgsFx: RgsCurrencyService,
    private readonly adminEvents: AdminEventsService,
    private readonly agentEvents: AgentEventsService,
    @Inject(forwardRef(() => QuestProgressService))
    private readonly questProgress: QuestProgressService,
    private readonly bigWins: BigWinService,
    private readonly leaderboard: LeaderboardService,
    private readonly settings: SettingsService,
    private readonly summaries: SummaryService,
  ) {}

  private operatorOk(operatorId: number): boolean {
    const expected = this.config.get<number>('operatorId') ?? 0;
    if (!expected) return true; // not configured yet
    return operatorId === expected;
  }

  private async auditSafe(
    action: string,
    playerId: number | undefined,
    request: unknown,
    response: unknown,
  ) {
    try {
      await this.audit.log({ action, playerId, request, response });
    } catch {
      // never fail RGS call because audit failed
    }
  }

  // ─── Authenticate ───────────────────────────────────────────
  async authenticate(dto: AuthenticateDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      const res = rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
      await this.auditSafe('Authenticate', undefined, dto, res);
      return res;
    }

    try {
      let playerId: number | null = null;
      let sessionToken = dto.Token;

      if (dto.Token) {
        const session = await this.sessions.findValidSession(dto.Token);
        if (!session) {
          const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token');
          await this.auditSafe('Authenticate', undefined, dto, res);
          return res;
        }
        playerId = session.playerId;
        sessionToken = session.token;
      } else if (dto.UserName && dto.Password) {
        const player = await this.prisma.player.findUnique({
          where: { username: dto.UserName },
        });
        if (!player?.passwordHash) {
          const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid credentials');
          await this.auditSafe('Authenticate', undefined, dto, res);
          return res;
        }
        const ok = await bcrypt.compare(dto.Password, player.passwordHash);
        if (!ok) {
          const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid credentials');
          await this.auditSafe('Authenticate', player.id, dto, res);
          return res;
        }
        playerId = player.id;
        const session = await this.sessions.create(player.id);
        sessionToken = session.token;
      } else {
        const res = rgsFail(RgsError.INVALID_TOKEN, 'Token or UserName/Password required');
        await this.auditSafe('Authenticate', undefined, dto, res);
        return res;
      }

      const player = await this.prisma.player.findUnique({
        where: { id: playerId },
        include: { wallet: true },
      });
      if (!player) {
        const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id');
        await this.auditSafe('Authenticate', playerId, dto, res);
        return res;
      }
      if (player.isBlocked) {
        const res = rgsFail(RgsError.PLAYER_BLOCKED, 'Player Is Blocked');
        await this.auditSafe('Authenticate', player.id, dto, res);
        return res;
      }

      const snap = player.wallet
        ? this.balances.toSnapshot(player.wallet)
        : await this.balances.getSnapshot(player.id);

      const res = rgsOk({
        OperatorId: dto.OperatorId,
        Name: player.nickname,
        NickName: player.nickname,
        UserName: player.username,
        Token: sessionToken!,
        TotalBalance: await this.rgsFx.toRgsAmount(snap.playableBalance),
        Gender: player.gender ?? false,
        // Provider: game UI shows this currency (MMK when RGS_DISPLAY_CURRENCY=MMK)
        Currency: this.rgsFx.displayCurrency(),
        Country: player.country ?? '',
        PlayerId: player.id,
        UserIP: '',
      });
      await this.auditSafe('Authenticate', player.id, dto, res);
      return res;
    } catch (e) {
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('Authenticate', undefined, dto, res);
      return res;
    }
  }

  // ─── GetBalance ─────────────────────────────────────────────
  async getBalance(dto: GetBalanceDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      return rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
    }

    const session = await this.sessions.findValidSession(dto.Token);
    if (!session) {
      const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token', {
        PlayerId: dto.PlayerId,
        Token: dto.Token,
      });
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    }
    if (session.playerId !== dto.PlayerId) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    }

    const player = await this.prisma.player.findUnique({
      where: { id: dto.PlayerId },
    });
    if (!player) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    }
    if (player.isBlocked) {
      const res = rgsFail(RgsError.PLAYER_BLOCKED, 'Player Is Blocked');
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    }

    try {
      const snap = await this.balances.getSnapshot(dto.PlayerId);
      const res = rgsOk({
        PlayerId: dto.PlayerId,
        TotalBalance: await this.rgsFx.toRgsAmount(snap.playableBalance),
        BonusWin: await this.rgsFx.toRgsAmount(snap.bonusWin),
        BonusMoney: await this.rgsFx.toRgsAmount(snap.bonusMoney),
        FrozenMoney: await this.rgsFx.toRgsAmount(snap.frozenMoney),
        Token: dto.Token,
      });
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    } catch (e) {
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('GetBalance', dto.PlayerId, dto, res);
      return res;
    }
  }

  // ─── Withdraw (Bet) ─────────────────────────────────────────
  async withdraw(dto: WithdrawDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      return rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
    }

    const session = await this.sessions.findValidSession(dto.Token);
    if (!session) {
      const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token', {
        PlatformTransactionId: 0,
        PlayerId: dto.PlayerId,
        Token: dto.Token,
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }
    if (session.playerId !== dto.PlayerId) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }

    const player = await this.prisma.player.findUnique({
      where: { id: dto.PlayerId },
    });
    if (!player) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }
    if (player.isBlocked) {
      const res = rgsFail(RgsError.PLAYER_BLOCKED, 'Player Is Blocked');
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }
    if (!this.rgsFx.accepts(dto.Currency, player.currency)) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }
    if (dto.WithdrawAmount < 0) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }

    const amountUsd = await this.rgsFx.toWalletUsd(
      dto.WithdrawAmount,
      dto.Currency,
      player.currency,
    );
    const rgsId = BigInt(dto.RGSTransactionId);
    const bonusMode = dto.BonusDefId != null;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.transaction.findUnique({
          where: { rgsTransactionId: rgsId },
        });
        if (existing) {
          return {
            kind: 'dup' as const,
          };
        }

        let snap;
        let bonusPortion = '0.0000';
        if (bonusMode) {
          snap = await this.balances.debitBonusWallets(
            dto.PlayerId,
            amountUsd,
            tx,
          );
        } else {
          const debit = await this.balances.debitPlayable(
            dto.PlayerId,
            amountUsd,
            tx,
          );
          snap = debit.snap;
          bonusPortion = debit.fromBonus;
        }

        const created = await tx.transaction.create({
          data: {
            playerId: dto.PlayerId,
            rgsTransactionId: rgsId,
            typeId: dto.TypeId,
            direction: 'withdraw',
            amount: new Prisma.Decimal(amountUsd),
            bonusPortion: new Prisma.Decimal(bonusPortion),
            currency: player.currency,
            gameId: dto.GameId,
            bonusDefId: dto.BonusDefId ?? null,
            status: 'completed',
          },
        });

        await tx.transaction.update({
          where: { id: created.id },
          data: { platformTransactionId: BigInt(created.id) },
        });

        await this.summaries.recordBet(player.agentId, amountUsd, tx);

        return {
          kind: 'ok' as const,
          snap,
          platformTransactionId: created.id,
        };
      });

      if (result.kind === 'dup') {
        const res = rgsFail(
          RgsError.TRANSACTION_ALREADY_COMPLETE,
          'Transaction Already Complete',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
        return res;
      }

      const total = this.balances.resolveTotal(result.snap, bonusMode);
      const res = rgsOk({
        PlayerId: dto.PlayerId,
        Token: dto.Token,
        TotalBalance: await this.rgsFx.toRgsAmount(total),
        PlatformTransactionId: Number(result.platformTransactionId),
      });
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      this.adminEvents.emitActivity('bet');
      void this.agentEvents.emitActivityForPlayerAgent(player.agentId, 'bet');
      void this.questProgress.onBet(dto.PlayerId, amountUsd);
      if (!bonusMode) {
        void this.leaderboard.onBet(dto.PlayerId, amountUsd);
      }
      return res;
    } catch (e) {
      if (this.isNotEnough(e)) {
        // Test tool expected shape: Token "" / PlayerId 0 on insufficient funds
        const res = rgsFail(RgsError.NOT_ENOUGH_BALANCE, 'Not Enough Balance', {
          PlatformTransactionId: 0,
          PlayerId: 0,
          Token: '',
        });
        await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
        return res;
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const res = rgsFail(
          RgsError.TRANSACTION_ALREADY_COMPLETE,
          'Transaction Already Complete',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
        return res;
      }
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('Withdraw', dto.PlayerId, dto, res);
      return res;
    }
  }

  // ─── Deposit (Win) ──────────────────────────────────────────
  async deposit(dto: DepositDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      return rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
    }

    // Docs: process even with expired token — only check token exists
    const session = await this.sessions.findExistingSession(dto.Token);
    if (!session) {
      const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token', {
        PlatformTransactionId: 0,
        PlayerId: dto.PlayerId,
        Token: dto.Token,
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }
    if (session.playerId !== dto.PlayerId) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }

    const player = await this.prisma.player.findUnique({
      where: { id: dto.PlayerId },
    });
    if (!player) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }
    if (!this.rgsFx.accepts(dto.Currency, player.currency)) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }
    if (dto.DepositAmount < 0) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }

    const amountUsd = await this.rgsFx.toWalletUsd(
      dto.DepositAmount,
      dto.Currency,
      player.currency,
    );
    const rgsId = BigInt(dto.RGSTransactionId);
    const bonusMode = dto.BonusDefId != null;
    const { winFeePercent } = await this.settings.getFeePercents();

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.transaction.findUnique({
          where: { rgsTransactionId: rgsId },
        });
        if (existing) {
          return { kind: 'dup' as const };
        }

        let betUsd = '0';
        if (dto.RGSRelatedTransactionId != null) {
          const related = await tx.transaction.findUnique({
            where: {
              rgsTransactionId: BigInt(dto.RGSRelatedTransactionId),
            },
          });
          if (related?.direction === 'withdraw') {
            betUsd = related.amount.toString();
          }
        }

        let feeUsd = '0.0000';
        let feePercent = '0.0000';
        let creditUsd = amountUsd;
        if (!bonusMode) {
          const fee = calcWinFee(amountUsd, betUsd, winFeePercent);
          feeUsd = fee.feeUsd;
          feePercent = fee.feePercent;
          creditUsd = fee.creditedUsd;
        }

        const snap = bonusMode
          ? await this.balances.creditBonusWin(dto.PlayerId, amountUsd, tx)
          : await this.balances.creditReal(dto.PlayerId, creditUsd, tx);

        const created = await tx.transaction.create({
          data: {
            playerId: dto.PlayerId,
            rgsTransactionId: rgsId,
            rgsRelatedTransactionId:
              dto.RGSRelatedTransactionId != null
                ? BigInt(dto.RGSRelatedTransactionId)
                : null,
            typeId: dto.TypeId,
            direction: 'deposit',
            amount: new Prisma.Decimal(amountUsd),
            feeUsd: new Prisma.Decimal(feeUsd),
            feePercent: new Prisma.Decimal(feePercent),
            currency: player.currency,
            gameId: dto.GameId ?? null,
            bonusDefId: dto.BonusDefId ?? null,
            status: 'completed',
          },
        });

        await tx.transaction.update({
          where: { id: created.id },
          data: { platformTransactionId: BigInt(created.id) },
        });

        await this.summaries.recordWin(player.agentId, amountUsd, feeUsd, tx);

        return {
          kind: 'ok' as const,
          snap,
          platformTransactionId: created.id,
        };
      });

      if (result.kind === 'dup') {
        const res = rgsFail(
          RgsError.DEPOSIT_ALREADY_RECEIVED,
          'The Deposit Transaction Already Received',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('Deposit', dto.PlayerId, dto, res);
        return res;
      }

      const total = this.balances.resolveTotal(result.snap, bonusMode);
      const res = rgsOk({
        PlayerId: dto.PlayerId,
        Token: dto.Token,
        TotalBalance: await this.rgsFx.toRgsAmount(total),
        PlatformTransactionId: Number(result.platformTransactionId),
      });
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      this.adminEvents.emitActivity('win');
      void this.agentEvents.emitActivityForPlayerAgent(player.agentId, 'win');
      if (!bonusMode) {
        void this.bigWins.maybeRecordWin({
          playerId: dto.PlayerId,
          amountUsd,
          gameId: dto.GameId ?? null,
          player: {
            id: player.id,
            username: player.username,
            nickname: player.nickname,
            agentId: player.agentId,
          },
        });
        void this.leaderboard.onWin(dto.PlayerId, amountUsd);
        void this.questProgress.onWin(dto.PlayerId, amountUsd);
      }
      return res;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const res = rgsFail(
          RgsError.DEPOSIT_ALREADY_RECEIVED,
          'The Deposit Transaction Already Received',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('Deposit', dto.PlayerId, dto, res);
        return res;
      }
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('Deposit', dto.PlayerId, dto, res);
      return res;
    }
  }

  // ─── WithdrawAndDeposit (bet + win in one call) ─────────────
  async withdrawAndDeposit(dto: WithdrawAndDepositDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      return rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
    }

    const session = await this.sessions.findValidSession(dto.Token);
    if (!session) {
      const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token', {
        PlatformTransactionId: 0,
        PlayerId: dto.PlayerId,
        Token: dto.Token,
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }
    if (session.playerId !== dto.PlayerId) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }

    const player = await this.prisma.player.findUnique({
      where: { id: dto.PlayerId },
    });
    if (!player) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }
    if (player.isBlocked) {
      const res = rgsFail(RgsError.PLAYER_BLOCKED, 'Player Is Blocked');
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }
    if (!this.rgsFx.accepts(dto.Currency, player.currency)) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }
    if (dto.WithdrawAmount < 0 || dto.DepositAmount < 0) {
      const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount', {
        PlatformTransactionId: 0,
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }

    const withdrawUsd = await this.rgsFx.toWalletUsd(
      dto.WithdrawAmount,
      dto.Currency,
      player.currency,
    );
    const depositUsd = await this.rgsFx.toWalletUsd(
      dto.DepositAmount,
      dto.Currency,
      player.currency,
    );
    const rgsId = BigInt(dto.RGSTransactionId);
    const bonusMode = dto.BonusDefId != null;
    const { winFeePercent } = await this.settings.getFeePercents();

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.transaction.findUnique({
          where: { rgsTransactionId: rgsId },
        });
        if (existing) {
          return { kind: 'dup' as const };
        }

        // Store as withdraw + linked deposit so Rollback can reverse both
        // (same pattern as separate Withdraw then Deposit).
        if (bonusMode) {
          await this.balances.debitBonusWallets(dto.PlayerId, withdrawUsd, tx);
          const snap = await this.balances.creditBonusWin(
            dto.PlayerId,
            depositUsd,
            tx,
          );
          const withdrawTx = await tx.transaction.create({
            data: {
              playerId: dto.PlayerId,
              rgsTransactionId: rgsId,
              typeId: dto.TypeId,
              direction: 'withdraw',
              amount: new Prisma.Decimal(withdrawUsd),
              currency: player.currency,
              gameId: dto.GameId,
              bonusDefId: dto.BonusDefId ?? null,
              status: 'completed',
            },
          });
          await tx.transaction.update({
            where: { id: withdrawTx.id },
            data: { platformTransactionId: BigInt(withdrawTx.id) },
          });
          await this.summaries.recordBet(player.agentId, withdrawUsd, tx);
          if (toDecimal(depositUsd).gt(0)) {
            const depositTx = await tx.transaction.create({
              data: {
                playerId: dto.PlayerId,
                rgsTransactionId: -rgsId,
                rgsRelatedTransactionId: rgsId,
                typeId: dto.TypeId,
                direction: 'deposit',
                amount: new Prisma.Decimal(depositUsd),
                currency: player.currency,
                gameId: dto.GameId,
                bonusDefId: dto.BonusDefId ?? null,
                status: 'completed',
              },
            });
            await tx.transaction.update({
              where: { id: depositTx.id },
              data: { platformTransactionId: BigInt(depositTx.id) },
            });
            await this.summaries.recordWin(
              player.agentId,
              depositUsd,
              '0',
              tx,
            );
          }
          return {
            kind: 'ok' as const,
            snap,
            platformTransactionId: withdrawTx.id,
          };
        }

        // Normal play: bonusMoney first, then real; win fee on net win
        const debit = await this.balances.debitPlayable(
          dto.PlayerId,
          withdrawUsd,
          tx,
        );
        const fee = calcWinFee(depositUsd, withdrawUsd, winFeePercent);
        const snap = await this.balances.creditReal(
          dto.PlayerId,
          fee.creditedUsd,
          tx,
        );
        const withdrawTx = await tx.transaction.create({
          data: {
            playerId: dto.PlayerId,
            rgsTransactionId: rgsId,
            typeId: dto.TypeId,
            direction: 'withdraw',
            amount: new Prisma.Decimal(withdrawUsd),
            bonusPortion: new Prisma.Decimal(debit.fromBonus),
            currency: player.currency,
            gameId: dto.GameId,
            bonusDefId: null,
            status: 'completed',
          },
        });
        await tx.transaction.update({
          where: { id: withdrawTx.id },
          data: { platformTransactionId: BigInt(withdrawTx.id) },
        });
        await this.summaries.recordBet(player.agentId, withdrawUsd, tx);
        if (toDecimal(depositUsd).gt(0)) {
          const depositTx = await tx.transaction.create({
            data: {
              playerId: dto.PlayerId,
              rgsTransactionId: -rgsId,
              rgsRelatedTransactionId: rgsId,
              typeId: dto.TypeId,
              direction: 'deposit',
              amount: new Prisma.Decimal(depositUsd),
              feeUsd: new Prisma.Decimal(fee.feeUsd),
              feePercent: new Prisma.Decimal(fee.feePercent),
              currency: player.currency,
              gameId: dto.GameId,
              bonusDefId: null,
              status: 'completed',
            },
          });
          await tx.transaction.update({
            where: { id: depositTx.id },
            data: { platformTransactionId: BigInt(depositTx.id) },
          });
          await this.summaries.recordWin(
            player.agentId,
            depositUsd,
            fee.feeUsd,
            tx,
          );
        }
        return {
          kind: 'ok' as const,
          snap,
          platformTransactionId: withdrawTx.id,
        };
      });

      if (result.kind === 'dup') {
        const res = rgsFail(
          RgsError.TRANSACTION_ALREADY_COMPLETE,
          'Transaction Already Complete',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
        return res;
      }

      const total = this.balances.resolveTotal(result.snap, bonusMode);
      const res = rgsOk({
        PlayerId: dto.PlayerId,
        Token: dto.Token,
        TotalBalance: await this.rgsFx.toRgsAmount(total),
        PlatformTransactionId: Number(result.platformTransactionId),
      });
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      this.adminEvents.emitActivity('bet_win');
      void this.agentEvents.emitActivityForPlayerAgent(
        player.agentId,
        'bet_win',
      );
      if (toDecimal(withdrawUsd).gt(0)) {
        void this.questProgress.onBet(dto.PlayerId, withdrawUsd);
        if (!bonusMode) {
          void this.leaderboard.onBet(dto.PlayerId, withdrawUsd);
        }
      }
      if (!bonusMode && toDecimal(depositUsd).gt(0)) {
        void this.bigWins.maybeRecordWin({
          playerId: dto.PlayerId,
          amountUsd: depositUsd,
          gameId: dto.GameId ?? null,
          player: {
            id: player.id,
            username: player.username,
            nickname: player.nickname,
            agentId: player.agentId,
          },
        });
        void this.leaderboard.onWin(dto.PlayerId, depositUsd);
        void this.questProgress.onWin(dto.PlayerId, depositUsd);
      }
      return res;
    } catch (e) {
      if (this.isNotEnough(e)) {
        const res = rgsFail(RgsError.NOT_ENOUGH_BALANCE, 'Not Enough Balance', {
          PlatformTransactionId: 0,
          PlayerId: dto.PlayerId,
          Token: dto.Token,
        });
        await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
        return res;
      }
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const res = rgsFail(
          RgsError.TRANSACTION_ALREADY_COMPLETE,
          'Transaction Already Complete',
          { PlayerId: dto.PlayerId, Token: dto.Token },
        );
        await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
        return res;
      }
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('WithdrawAndDeposit', dto.PlayerId, dto, res);
      return res;
    }
  }

  // ─── Rollback ───────────────────────────────────────────────
  async rollback(dto: RollbackDto) {
    if (!this.operatorOk(dto.OperatorId)) {
      return rgsFail(RgsError.GENERAL_ERROR, 'Wrong OperatorId');
    }

    // Docs: expired token OK if token exists
    const session = await this.sessions.findExistingSession(dto.Token);
    if (!session) {
      const res = rgsFail(RgsError.INVALID_TOKEN, 'Invalid Token', {
        Token: dto.Token,
      });
      await this.auditSafe('Rollback', dto.PlayerId, dto, res);
      return res;
    }
    if (session.playerId !== dto.PlayerId) {
      const res = rgsFail(RgsError.WRONG_PLAYER_ID, 'Wrong Player Id', {
        PlayerId: 0,
        Token: '',
      });
      await this.auditSafe('Rollback', dto.PlayerId, dto, res);
      return res;
    }

    const rgsId = BigInt(dto.RGSTransactionId);

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const original = await tx.transaction.findUnique({
          where: { rgsTransactionId: rgsId },
        });

        if (!original || original.playerId !== dto.PlayerId) {
          return { kind: 'missing' as const };
        }

        // Idempotent success if already rolled back
        if (original.status === 'rolled_back') {
          const snap = await this.balances.getSnapshot(dto.PlayerId, tx);
          return { kind: 'ok' as const, snap, bonusMode: original.bonusDefId != null };
        }

        // Withdraw, WithdrawAndDeposit (legacy single row), or withdraw half of W+D
        const rollable =
          original.direction === 'withdraw' ||
          original.direction === 'withdraw_deposit';
        if (!rollable) {
          return { kind: 'invalid' as const };
        }

        const bonusMode = original.bonusDefId != null;
        const amount = original.amount.toString();
        const bonusPortion = original.bonusPortion?.toString?.() ?? '0';
        const fromBonus = toDecimal(bonusPortion);
        const fromReal = toDecimal(amount).minus(fromBonus);
        const playerRow = await tx.player.findUnique({
          where: { id: dto.PlayerId },
          select: { agentId: true },
        });
        const dayKey = yangonDateKey(original.createdAt);

        // Reverse withdraw: put money back into the buckets it came from
        let snap = bonusMode
          ? await this.balances.creditBonusWin(dto.PlayerId, amount, tx)
          : await this.balances.creditPlayableSplit(
              dto.PlayerId,
              formatMoney(fromBonus),
              formatMoney(fromReal),
              tx,
            );

        await this.summaries.reverseDelta(
          playerRow?.agentId,
          { betUsd: amount, betCount: 1 },
          tx,
          dayKey,
        );

        // Also reverse related wins (Deposit / W+D companion with same related id)
        // Wallet was credited amount - feeUsd for normal play
        const relatedWins = await tx.transaction.findMany({
          where: {
            playerId: dto.PlayerId,
            rgsRelatedTransactionId: rgsId,
            direction: 'deposit',
            status: 'completed',
          },
        });

        for (const win of relatedWins) {
          const winBonus = win.bonusDefId != null;
          const feeUsd = win.feeUsd?.toString?.() ?? '0';
          const credited = formatMoney(
            toDecimal(win.amount.toString()).minus(toDecimal(feeUsd)),
          );
          snap = winBonus
            ? await this.balances.debitBonusWallets(
                dto.PlayerId,
                win.amount.toString(),
                tx,
              )
            : await this.balances.debitReal(dto.PlayerId, credited, tx);

          await this.summaries.reverseDelta(
            playerRow?.agentId,
            {
              winUsd: win.amount.toString(),
              winFeeUsd: feeUsd,
              winCount: 1,
            },
            tx,
            yangonDateKey(win.createdAt),
          );

          await tx.transaction.update({
            where: { id: win.id },
            data: { status: 'rolled_back' },
          });
        }

        await tx.transaction.update({
          where: { id: original.id },
          data: { status: 'rolled_back' },
        });

        return { kind: 'ok' as const, snap, bonusMode };
      });

      if (result.kind === 'missing') {
        const res = rgsFail(RgsError.TRANSACTION_NOT_FOUND, 'Transaction Not Found', {
          Token: dto.Token,
        });
        await this.auditSafe('Rollback', dto.PlayerId, dto, res);
        return res;
      }
      if (result.kind === 'invalid') {
        const res = rgsFail(RgsError.GENERAL_ERROR, 'Only withdraw can be rolled back', {
          Token: dto.Token,
        });
        await this.auditSafe('Rollback', dto.PlayerId, dto, res);
        return res;
      }

      const total = this.balances.resolveTotal(result.snap, result.bonusMode);
      const res = rgsOk({
        TotalBalance: await this.rgsFx.toRgsAmount(total),
        Token: dto.Token,
      });
      await this.auditSafe('Rollback', dto.PlayerId, dto, res);
      return res;
    } catch (e) {
      if (this.isNotEnough(e)) {
        // Win reverse failed (rare) — surface as general/wrong amount
        const res = rgsFail(RgsError.WRONG_AMOUNT, 'Wrong Transaction Amount');
        await this.auditSafe('Rollback', dto.PlayerId, dto, res);
        return res;
      }
      const res = rgsFail(
        RgsError.GENERAL_ERROR,
        e instanceof Error ? e.message : 'General Error',
      );
      await this.auditSafe('Rollback', dto.PlayerId, dto, res);
      return res;
    }
  }

  private isNotEnough(e: unknown): boolean {
    if (e instanceof BadRequestException) {
      const body = e.getResponse();
      if (typeof body === 'object' && body && 'code' in body) {
        return (body as { code: string }).code === 'NOT_ENOUGH_BALANCE';
      }
      return String(e.message).includes('Not enough');
    }
    return false;
  }
}
