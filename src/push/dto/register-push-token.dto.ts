import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class RegisterPushTokenDto {
  /** ExpoPushToken[...] */
  @IsString()
  @MaxLength(255)
  token!: string;

  @IsString()
  @IsIn(['ios', 'android', 'web'])
  platform!: 'ios' | 'android' | 'web';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceId?: string;
}

export class DeactivatePushTokenDto {
  @IsString()
  @MaxLength(255)
  token!: string;
}
