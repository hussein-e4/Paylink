import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ReconciliationService, SettlementRecordInput } from './reconciliation.service';

export class SettlementRecordDto implements SettlementRecordInput {
  @ApiProperty() paymentReference!: string;
  @ApiProperty({ example: '350.00' }) amount!: string;
  @ApiProperty({ enum: ['paid', 'failed'] }) outcome!: 'paid' | 'failed';
}

export class ReconcileFileDto {
  @ApiProperty({ example: 'ELECTROCO' }) billerCode!: string;
  @ApiProperty({ example: 'electroco-2026-12-18' }) fileReference!: string;
  @ApiProperty({ example: '2026-12-18' }) settlementDate!: string;
  @ApiPropertyOptional({ type: [SettlementRecordDto] }) records?: SettlementRecordDto[];
  @ApiPropertyOptional({ description: 'Optional CSV content: paymentReference,amount,outcome' })
  csv?: string;
}

@ApiTags('reconciliations')
@Controller('reconciliations')
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Upload a biller settlement file and run reconciliation' })
  @ApiResponse({ status: 201 })
  reconcile(@Body() body: ReconcileFileDto) {
    return this.reconciliation.reconcile(body);
  }

  @Get()
  @ApiOperation({ summary: 'List uploaded settlement files and issue counts' })
  @ApiResponse({ status: 200 })
  list() {
    return this.reconciliation.listFiles();
  }

  @Get(':id/issues')
  @ApiOperation({ summary: 'View the reconciliation difference report for a settlement file' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  issues(@Param('id') id: string) {
    return this.reconciliation.report(id);
  }

  @Patch('issues/:issueId/resolve')
  @ApiOperation({ summary: 'Mark a reconciliation issue as resolved after support review' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  resolve(@Param('issueId') issueId: string) {
    return this.reconciliation.resolveIssue(issueId);
  }
}
