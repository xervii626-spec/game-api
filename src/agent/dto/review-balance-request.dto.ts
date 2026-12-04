import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ReviewBalanceRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;
}
