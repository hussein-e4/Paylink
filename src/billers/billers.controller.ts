import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PaymentProcessor } from '../payments/payment-processor';
import type { Transaction } from '../wallet/wallet.service';

@ApiTags('billers')
@Controller('billers')
export class BillersController {
  constructor(
    @Inject('PG_TRANSACTION') private readonly transaction: Transaction,
    private readonly processor: PaymentProcessor,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List active billers and the input fields each service requires' })
  @ApiResponse({ status: 200 })
  async list() {
    const { rows } = await this.transaction((q) =>
      q.query<{
        billerCode: string;
        billerName: string;
        kind: string;
        serviceId: string;
        serviceCode: string;
        serviceName: string;
        requiredInputs: unknown;
        minAmount: string;
        maxAmount: string;
      }>(
        `SELECT b.code AS "billerCode", b.name AS "billerName", b.kind,
                s.id AS "serviceId", s.code AS "serviceCode", s.name AS "serviceName",
                s.required_inputs AS "requiredInputs",
                s.min_amount::text AS "minAmount", s.max_amount::text AS "maxAmount"
         FROM biller_services s
         JOIN billers b ON b.id = s.biller_id
         WHERE b.is_active AND s.is_active
         ORDER BY b.code, s.code`,
      ),
    );
    return rows;
  }

  @Post(':code/callback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Receive an asynchronous outcome callback from a biller (e.g. TopUpNet)' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['eventId', 'reference', 'status'],
      properties: {
        eventId: { type: 'string' },
        reference: { type: 'string' },
        status: { type: 'string', enum: ['success', 'failed'] },
        transactionId: { type: 'string' },
        reason: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Callback processed or duplicate ignored' })
  @ApiResponse({ status: 400, description: 'Malformed callback payload' })
  @ApiResponse({ status: 404, description: 'Unknown biller or payment' })
  callback(@Param('code') code: string, @Body() body: Record<string, unknown>) {
    return this.processor.handleCallback(code.toUpperCase(), body);
  }
}
