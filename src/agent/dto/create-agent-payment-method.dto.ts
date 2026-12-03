import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateAgentPaymentMethodDto {
  @IsString()
  @IsIn(['deposit', 'withdraw'])
  type!: 'deposit' | 'withdraw';

  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  @Matches(/^[0-9+\-\s()]+$/, {
    message: 'phone must contain only digits and phone symbols',
  })
  phone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  accountName?: string;

  /** Uploaded logo image URL (optional — initials shown when empty) */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  logoUrl?: string;
}
