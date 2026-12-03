import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class UpdateBigWinThresholdDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'Amount must be a positive MMK value (max 2 decimals)',
  })
  amountMmk?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  label?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
