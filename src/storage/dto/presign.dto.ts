import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class PresignDto {
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  contentType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  folder?: string;
}
