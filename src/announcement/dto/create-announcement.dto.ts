import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateAnnouncementDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(1000)
  description!: string;

  /** all | master | sub */
  @IsString()
  @IsIn(['all', 'master', 'sub'])
  audienceType!: 'all' | 'master' | 'sub';

  @ValidateIf((o: CreateAnnouncementDto) => o.audienceType !== 'all')
  @Type(() => Number)
  @IsInt()
  targetAgentId?: number;
}
