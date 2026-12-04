import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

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

  /** Starting float credit in MMK (can be 0). */
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'initialBalanceMmk must be a number with up to 2 decimals',
  })
  initialBalanceMmk!: string;
}
