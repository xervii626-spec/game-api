import { Transform } from 'class-transformer';
import {
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateMasterAgentDto {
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
  @MaxLength(30)
  @Matches(/^[0-9+\-\s()]+$/, {
    message: 'phone must contain only digits and phone symbols',
  })
  phone!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(50)
  password!: string;

  /** Starting float credit in MMK. Optional — defaults to "0". */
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
