import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { OpsReportsService } from './ops-reports.service';
import { CommissionPreviewDto, SuspendAccountDto } from './ops-reports.dto';

@Controller()
export class OpsReportsController {
  constructor(private readonly opsReportsService: OpsReportsService) {}

  @Get('support/accounts')
  searchAccounts(@Query('q') q: string) {
    return this.opsReportsService.searchAccounts(q);
  }

  @Post('support/accounts/:id/suspend')
  suspendAccount(@Param('id') id: string, @Body() dto: SuspendAccountDto) {
    return this.opsReportsService.suspendAccount(id, dto);
  }

  @Post('agents/commission/preview')
  previewCommission(@Body() dto: CommissionPreviewDto) {
    return this.opsReportsService.calculateAgentCommission(dto);
  }

  @Get('reports/daily')
  dailySummary(@Query('date') date?: string) {
    return this.opsReportsService.dailySummary(date);
  }
}
