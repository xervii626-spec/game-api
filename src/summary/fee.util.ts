import { formatMoney, toDecimal } from '../common/utils/money.util';

/** Fee on positive net win only: max(win - bet, 0) × percent / 100 */
export function calcWinFee(
  winUsd: string | number,
  betUsd: string | number,
  feePercent: string | number,
): { feeUsd: string; feePercent: string; creditedUsd: string; netWinUsd: string } {
  const win = toDecimal(winUsd);
  const bet = toDecimal(betUsd);
  const pct = toDecimal(feePercent);
  const net = win.minus(bet);
  const netWin = net.gt(0) ? net : toDecimal(0);
  const fee =
    pct.gt(0) && netWin.gt(0) ? netWin.mul(pct).div(100) : toDecimal(0);
  const credited = win.minus(fee);
  return {
    feeUsd: formatMoney(fee),
    feePercent: formatMoney(pct),
    creditedUsd: formatMoney(credited.lt(0) ? 0 : credited),
    netWinUsd: formatMoney(netWin),
  };
}

/** Deposit fee: amount × percent / 100 (player credited = amount − fee) */
export function calcDepositFee(
  amountUsd: string | number,
  feePercent: string | number,
): { feeUsd: string; feePercent: string; creditedUsd: string } {
  return calcAmountFee(amountUsd, feePercent);
}

/** Withdraw fee: amount × percent / 100 (cash payout = amount − fee) */
export function calcWithdrawFee(
  amountUsd: string | number,
  feePercent: string | number,
): { feeUsd: string; feePercent: string; creditedUsd: string } {
  return calcAmountFee(amountUsd, feePercent);
}

function calcAmountFee(
  amountUsd: string | number,
  feePercent: string | number,
): { feeUsd: string; feePercent: string; creditedUsd: string } {
  const amount = toDecimal(amountUsd);
  const pct = toDecimal(feePercent);
  const fee = pct.gt(0) && amount.gt(0) ? amount.mul(pct).div(100) : toDecimal(0);
  const credited = amount.minus(fee);
  return {
    feeUsd: formatMoney(fee),
    feePercent: formatMoney(pct),
    creditedUsd: formatMoney(credited.lt(0) ? 0 : credited),
  };
}
