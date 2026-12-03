import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateAgentPaymentMethodDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  @Matches(/^[0-9+\-\s()]+$/, {
    message: 'phone must contain only digits and phone symbols',
  })
  phone?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  accountName?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  /** Uploaded logo image URL — send null to remove the logo */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  logoUrl?: string | null;
}
