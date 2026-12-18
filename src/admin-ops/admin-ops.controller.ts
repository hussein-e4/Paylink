import { Body, Controller, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { AdminOpsService } from './admin-ops.service';
import { CreateBillerDto, UpdateSettingDto } from './admin-ops.dto';

@Controller('admin')
export class AdminOpsController {
  constructor(private readonly adminOpsService: AdminOpsService) {}

  @Post('billers')
  createBiller(@Body() dto: CreateBillerDto) {
    return this.adminOpsService.createBiller(dto);
  }

  @Patch('billers/:code/status')
  toggleBiller(@Param('code') code: string, @Body('active') active: boolean) {
    return this.adminOpsService.toggleBiller(code, Boolean(active));
  }

  @Get('settings')
  listSettings() {
    return this.adminOpsService.listSettings();
  }

  @Put('settings')
  updateSetting(@Body() dto: UpdateSettingDto) {
    return this.adminOpsService.updateSetting(dto);
  }
}
