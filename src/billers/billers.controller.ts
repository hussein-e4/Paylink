import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { NotFoundError, RejectedError } from '../common/errors';
import type { BillerKind } from '../fees/fee.config';
import { PaymentProcessor } from '../payments/payment-processor';
import type { Transaction } from '../wallet/wallet.service';

export class CreateBillerDto {
  @ApiProperty({ example: 'NETCO' }) code!: string;
  @ApiProperty({ example: 'NetCo Internet' }) name!: string;
  @ApiProperty({ enum: ['electricity', 'water', 'mobile', 'internet'] }) kind!: BillerKind;
}

export class UpdateBillerDto {
  @ApiPropertyOptional() name?: string;
  @ApiPropertyOptional() isActive?: boolean;
}

export class CreateServiceDto {
  @ApiProperty({ example: 'NETCO_DSL' }) code!: string;
  @ApiProperty({ example: 'Home Internet' }) name!: string;
  @ApiProperty({ type: [String], example: ['lineNumber'] }) requiredInputs!: string[];
  @ApiProperty({ example: '5.00' }) minAmount!: string;
  @ApiProperty({ example: '10000.00' }) maxAmount!: string;
}

export class UpdateServiceDto {
  @ApiPropertyOptional() name?: string;
  @ApiPropertyOptional() isActive?: boolean;
  @ApiPropertyOptional({ type: [String] }) requiredInputs?: string[];
  @ApiPropertyOptional() minAmount?: string;
  @ApiPropertyOptional() maxAmount?: string;
}

@ApiTags('billers')
@Controller('billers')
export class BillersController {
  constructor(
    @Inject('PG_TRANSACTION') private readonly transaction: Transaction,
    private readonly processor: PaymentProcessor,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List active billers and the input fields each service requires (FR-7)' })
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

  @Post()
  @ApiOperation({ summary: 'Admin adds a new biller to the catalog (FR-6)' })
  @ApiResponse({ status: 201 })
  async createBiller(@Body() body: CreateBillerDto) {
    if (!body.code || !body.name || !body.kind) {
      throw new RejectedError('code, name and kind are required');
    }
    const code = body.code.trim().toUpperCase();
    return this.transaction(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO billers (code, name, kind) VALUES ($1, $2, $3)
         RETURNING id, code, name, kind, is_active AS "isActive"`,
        [code, body.name.trim(), body.kind],
      );
      await q.query(
        `INSERT INTO audit_logs (actor_type, action, target_reference, reason)
         VALUES ('admin', 'biller.create', $1, 'admin created biller')`,
        [code],
      );
      return rows[0];
    });
  }

  @Patch('services/:id')
  @ApiOperation({ summary: 'Admin edits or disables a biller service (FR-6)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  async updateService(@Param('id') id: string, @Body() body: UpdateServiceDto) {
    return this.transaction(async (q) => {
      const { rows } = await q.query(
        `UPDATE biller_services
         SET name = COALESCE($2, name),
             is_active = COALESCE($3, is_active),
             required_inputs = COALESCE($4::jsonb, required_inputs),
             min_amount = COALESCE($5::numeric, min_amount),
             max_amount = COALESCE($6::numeric, max_amount)
         WHERE id = $1
         RETURNING id, code, name, is_active AS "isActive", required_inputs AS "requiredInputs",
                   min_amount::text AS "minAmount", max_amount::text AS "maxAmount"`,
        [
          id,
          body.name ?? null,
          body.isActive ?? null,
          body.requiredInputs ? JSON.stringify(body.requiredInputs) : null,
          body.minAmount ?? null,
          body.maxAmount ?? null,
        ],
      );
      if (!rows[0]) throw new NotFoundError('Service not found');
      await q.query(
        `INSERT INTO audit_logs (actor_type, action, target_reference, reason)
         VALUES ('admin', 'biller_service.update', $1, 'admin updated service')`,
        [id],
      );
      return rows[0];
    });
  }

  @Patch(':code')
  @ApiOperation({ summary: 'Admin edits or disables a biller (FR-6)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  async updateBiller(@Param('code') code: string, @Body() body: UpdateBillerDto) {
    const upper = code.toUpperCase();
    return this.transaction(async (q) => {
      const { rows } = await q.query(
        `UPDATE billers
         SET name = COALESCE($2, name),
             is_active = COALESCE($3, is_active)
         WHERE code = $1
         RETURNING id, code, name, kind, is_active AS "isActive"`,
        [upper, body.name ?? null, body.isActive ?? null],
      );
      if (!rows[0]) throw new NotFoundError(`Biller ${upper} not found`);
      await q.query(
        `INSERT INTO audit_logs (actor_type, action, target_reference, reason)
         VALUES ('admin', 'biller.update', $1, 'admin updated biller')`,
        [upper],
      );
      return rows[0];
    });
  }

  @Post(':code/services')
  @ApiOperation({ summary: 'Admin adds a service under a biller (FR-6)' })
  @ApiResponse({ status: 201 })
  @ApiResponse({ status: 404 })
  async addService(@Param('code') code: string, @Body() body: CreateServiceDto) {
    const upper = code.toUpperCase();
    return this.transaction(async (q) => {
      const biller = await q.query<{ id: string }>(`SELECT id FROM billers WHERE code = $1`, [upper]);
      if (!biller.rows[0]) throw new NotFoundError(`Biller ${upper} not found`);
      const { rows } = await q.query(
        `INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)
         RETURNING id, code, name, is_active AS "isActive", required_inputs AS "requiredInputs",
                   min_amount::text AS "minAmount", max_amount::text AS "maxAmount"`,
        [
          biller.rows[0].id,
          body.code.trim().toUpperCase(),
          body.name.trim(),
          JSON.stringify(body.requiredInputs ?? []),
          body.minAmount,
          body.maxAmount,
        ],
      );
      return rows[0];
    });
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
