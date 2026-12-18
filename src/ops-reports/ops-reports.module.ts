import { Module } from '@nestjs/common';
import { OpsReportsController } from './ops-reports.controller';
import { OpsReportsService } from './ops-reports.service';

@Module({
  controllers: [OpsReportsController],
  providers: [OpsReportsService],
})
export class OpsReportsModule {}
