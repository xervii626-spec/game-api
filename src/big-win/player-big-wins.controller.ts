import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { BigWinService } from './big-win.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  CurrentUser,
  JwtPayload,
} from '../common/decorators/current-user.decorator';

/** Logged-in player: only their own big-win history. */
@ApiTags('player-big-wins')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('player/big-wins')
export class PlayerBigWinsController {
  constructor(private readonly bigWins: BigWinService) {}

  @Get()
  list(
    @CurrentUser() user: JwtPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.bigWins.listForPlayer(user.sub, {
      page: page ? Number(page) : 1,
      limit: limit ? Number(limit) : 20,
    });
  }

  @Get(':id')
  async one(
    @CurrentUser() user: JwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    const row = await this.bigWins.getForPlayer(user.sub, id);
    if (!row) throw new NotFoundException('Big win not found');
    return row;
  }
}
