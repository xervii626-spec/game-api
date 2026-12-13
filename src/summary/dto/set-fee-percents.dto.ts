import { IsNumberString, IsOptional } from 'class-validator';

export class SetFeePercentsDto {
  @IsOptional()
  @IsNumberString()
  depositFeePercent?: string;

  @IsOptional()
  @IsNumberString()
  winFeePercent?: string;

  @IsOptional()
  @IsNumberString()
  withdrawFeePercent?: string;
}
