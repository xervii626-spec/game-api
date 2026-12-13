import { IsString, Matches } from 'class-validator';

export class SetDailyLoginBonusDto {
  /** MMK amount (converted to USD with current rate for wallet credit) */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'Amount must be a positive MMK value (max 2 decimals)',
  })
  dailyLoginBonusMmk!: string;
}
