import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class AdjustMasterAgentBalanceDto {
  @IsIn(['credit', 'debit'])
  direction!: 'credit' | 'debit';

  /** Absolute MMK amount (no sign). Max 2 decimals. */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'amountMmk must be a positive number with up to 2 decimals',
  })
  amountMmk!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}
