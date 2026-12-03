import {
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreatePaymentDto {
  /** MMK amount player pays (deposit) or wants to receive (withdraw) */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'amountMmk must be a positive number (max 2 decimals)',
  })
  amountMmk!: string;

  /** Agent payment method chosen by the player */
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  methodId!: number;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  method?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  playerNote?: string;
}
