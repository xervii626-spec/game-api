import { Controller, Post, Sse, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { PlayerEventsService } from './player-events.service';
import { PlayerSseTicketGuard } from './player-sse-ticket.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  CurrentUser,
  JwtPayload,
} from '../common/decorators/current-user.decorator';

@ApiTags('player-events')
@Controller('payments')
export class PlayerEventsController {
  constructor(private readonly events: PlayerEventsService) {}

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Post('events/ticket')
  ticket(@CurrentUser() user: JwtPayload) {
    return this.events.issueSseTicket(user.sub);
  }

  @UseGuards(PlayerSseTicketGuard)
  @Sse('events')
  stream(@CurrentUser() user: JwtPayload): Observable<MessageEvent> {
    return this.events.streamForPlayer(user.sub);
  }
}
