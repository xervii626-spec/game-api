import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PushService } from './push.service';
import {
  DeactivatePushTokenDto,
  RegisterPushTokenDto,
} from './dto/register-push-token.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  CurrentUser,
  JwtPayload,
} from '../common/decorators/current-user.decorator';

@ApiTags('push')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('push')
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Mobile registers its Expo push token after login. */
  @Post('token')
  register(@CurrentUser() user: JwtPayload, @Body() dto: RegisterPushTokenDto) {
    return this.push.registerToken(user.sub, dto);
  }

  /** Called on logout so this device stops receiving that player's pushes. */
  @Post('token/deactivate')
  deactivate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: DeactivatePushTokenDto,
  ) {
    return this.push.deactivateToken(user.sub, dto.token);
  }
}
