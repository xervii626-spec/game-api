import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SettingsService } from './settings.service';
import { SetTelegramRegisterDto } from './dto/set-telegram-register.dto';
import { SetDailyLoginBonusDto } from './dto/set-daily-login-bonus.dto';
import { SetBigWinThresholdDto } from './dto/set-big-win-threshold.dto';
import { CreateBigWinThresholdDto } from './dto/create-big-win-threshold.dto';
import { UpdateBigWinThresholdDto } from './dto/update-big-win-threshold.dto';
import { AdminJwtAuthGuard } from '../admin/admin-jwt-auth.guard';
import { AdminRolesGuard } from '../admin/admin-roles.guard';
import { Roles } from '../common/decorators/roles.decorator';

@ApiTags('admin-settings')
@ApiBearerAuth()
@UseGuards(AdminJwtAuthGuard, AdminRolesGuard)
@Roles('admin')
@Controller('admin/settings')
export class AdminSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get('telegram-register')
  getTelegram() {
    return this.settings.getPublicSettings();
  }

  @Put('telegram-register')
  setTelegram(@Body() dto: SetTelegramRegisterDto) {
    return this.settings.setTelegramRegisterUrl(dto.telegramRegisterUrl);
  }

  @Get('daily-login-bonus')
  async getDailyLogin() {
    return this.settings.getDailyLoginBonusAdmin();
  }

  @Put('daily-login-bonus')
  setDailyLogin(@Body() dto: SetDailyLoginBonusDto) {
    return this.settings.setDailyLoginBonusUsd(dto.dailyLoginBonusUsd);
  }

  /** Effective min threshold (compat). Prefer /big-win-thresholds list. */
  @Get('big-win-threshold')
  async getBigWin() {
    const bigWinThresholdMmk = await this.settings.getBigWinThresholdMmk();
    return { bigWinThresholdMmk };
  }

  @Put('big-win-threshold')
  setBigWin(@Body() dto: SetBigWinThresholdDto) {
    return this.settings.setBigWinThresholdMmk(dto.bigWinThresholdMmk);
  }

  @Get('big-win-thresholds')
  listBigWinThresholds() {
    return this.settings.listBigWinThresholds();
  }

  @Post('big-win-thresholds')
  createBigWinThreshold(@Body() dto: CreateBigWinThresholdDto) {
    return this.settings.createBigWinThreshold(dto.amountMmk, dto.label);
  }

  @Put('big-win-thresholds/:id')
  updateBigWinThreshold(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateBigWinThresholdDto,
  ) {
    return this.settings.updateBigWinThreshold(id, dto);
  }

  @Delete('big-win-thresholds/:id')
  deleteBigWinThreshold(@Param('id', ParseIntPipe) id: number) {
    return this.settings.deleteBigWinThreshold(id);
  }
}
