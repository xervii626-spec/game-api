import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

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
}
