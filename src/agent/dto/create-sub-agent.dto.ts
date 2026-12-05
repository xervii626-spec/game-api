import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateSubAgentDto {
  @IsString()
  @MinLength(3)
  @MaxLength(50)
  username!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(100)
  displayName!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(50)
  password!: string;

  /**
   * Starting float credit in MMK (can be 0).
   * Optional for older clients — defaults to "0".
   * Accepts number or string from JSON.
   */
  @IsOptional()
  @Transform(({ value }) => {
    if (value === undefined || value === null || value === '') return '0';
    return String(value);
  })
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'initialBalanceMmk must be a number with up to 2 decimals',
  })
  initialBalanceMmk?: string;
}
