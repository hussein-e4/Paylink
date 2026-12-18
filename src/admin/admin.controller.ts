import { Body, Controller, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { NotFoundError, RejectedError } from '../common/errors';
import type { Transaction } from '../wallet/wallet.service';

export class UpdateSettingDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  value!: Record<string, unknown>;
}

export class CreatePromotionDto {
  @ApiProperty({ example: 'ELECTROCO' }) billerCode!: string;
  @ApiProperty({ example: '2026-12-18T00:00:00Z' }) startsAt!: string;
  @ApiProperty({ example: '2026-12-25T23:59:59Z' }) endsAt!: string;
}

@ApiTags('admin')
@Controller('admin')
export class AdminController {
  constructor(@Inject('PG_TRANSACTION') private readonly transaction: Transaction) {}

  @Get('settings')
  @ApiOperation({ summary: 'View dynamic fee, limit and commission configuration (FR-24)' })
  @ApiResponse({ status: 200 })
  async settings() {
    return this.transaction(async (q) => {
      const settings = await q.query(
        `SELECT setting_key AS key, setting_value AS value, updated_at AS "updatedAt"
         FROM system_settings ORDER BY setting_key`,
      );
      const limits = await q.query(
        `SELECT verification_level AS "verificationLevel",
                daily_limit::text AS "dailyLimit",
                min_single_payment::text AS "minSinglePayment",
                max_single_payment::text AS "maxSinglePayment"
         FROM payment_limit_rules ORDER BY verification_level`,
      );
      return { settings: settings.rows, limits: limits.rows };
    });
  }

  @Put('settings/:key')
  @ApiOperation({ summary: 'Edit fee or limit values without redeploying (FR-24)' })
  @ApiResponse({ status: 200 })
  async updateSetting(@Param('key') key: string, @Body() body: UpdateSettingDto) {
    if (!body?.value || typeof body.value !== 'object') {
      throw new RejectedError('value object is required');
    }
    return this.transaction(async (q) => {
      if (key === 'limits_basic' || key === 'limits_verified') {
        const level = key === 'limits_basic' ? 'basic' : 'verified';
        const v = body.value as {
          dailyLimit?: string;
          minSinglePayment?: string;
          maxSinglePayment?: string;
        };
        await q.query(
          `UPDATE payment_limit_rules
           SET daily_limit = COALESCE($2::numeric, daily_limit),
               min_single_payment = COALESCE($3::numeric, min_single_payment),
               max_single_payment = COALESCE($4::numeric, max_single_payment)
           WHERE verification_level = $1`,
          [level, v.dailyLimit ?? null, v.minSinglePayment ?? null, v.maxSinglePayment ?? null],
        );
      }

      const { rows } = await q.query(
        `INSERT INTO system_settings (setting_key, setting_value, updated_at)
         VALUES ($1, $2::jsonb, now())
         ON CONFLICT (setting_key)
         DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_at = now()
         RETURNING setting_key AS key, setting_value AS value, updated_at AS "updatedAt"`,
        [key, JSON.stringify(body.value)],
      );
      await q.query(
        `INSERT INTO audit_logs (actor_type, action, target_reference, reason)
         VALUES ('admin', 'settings.update', $1, 'admin updated runtime setting')`,
        [key],
      );
      return rows[0];
    });
  }

  @Post('promotions')
  @ApiOperation({ summary: 'Configure a zero-fee promotion period for a biller (FR-16, FR-24)' })
  @ApiResponse({ status: 201 })
  @ApiResponse({ status: 404 })
  async addPromotion(@Body() body: CreatePromotionDto) {
    const code = body.billerCode.toUpperCase();
    return this.transaction(async (q) => {
      const biller = await q.query<{ id: string }>(`SELECT id FROM billers WHERE code = $1`, [code]);
      if (!biller.rows[0]) throw new NotFoundError(`Biller ${code} not found`);
      const { rows } = await q.query(
        `INSERT INTO promotions (biller_id, starts_at, ends_at)
         VALUES ($1, $2::timestamptz, $3::timestamptz)
         RETURNING id, biller_id AS "billerId", starts_at AS "startsAt", ends_at AS "endsAt"`,
        [biller.rows[0].id, body.startsAt, body.endsAt],
      );
      await q.query(
        `INSERT INTO audit_logs (actor_type, action, target_reference, reason)
         VALUES ('admin', 'promotion.create', $1, 'admin configured promotion period')`,
        [code],
      );
      return rows[0];
    });
  }

  @Get('reports/daily')
  @ApiOperation({ summary: 'View daily totals: payments, fees earned, commissions paid, failures per biller (FR-28)' })
  @ApiQuery({ name: 'date', required: false, example: '2026-12-18' })
  @ApiResponse({ status: 200 })
  async dailyReport(@Query('date') date?: string) {
    const day = date ?? new Date().toISOString().slice(0, 10);
    return this.transaction(async (q) => {
      const summary = await q.query<{
        completedCount: number;
        totalVolume: string;
        feesEarned: string;
        commissionsPaid: string;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE p.status = 'Completed')::int AS "completedCount",
           COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'Completed'), 0)::numeric(14,2)::text AS "totalVolume",
           COALESCE(SUM(p.fee) FILTER (WHERE p.status = 'Completed'), 0)::numeric(14,2)::text AS "feesEarned",
           COALESCE(SUM(c.amount), 0)::numeric(14,2)::text AS "commissionsPaid"
         FROM payments p
         LEFT JOIN commissions c ON c.payment_id = p.id
         WHERE (p.created_at AT TIME ZONE 'UTC')::date = $1::date`,
        [day],
      );
      const failures = await q.query<{ billerCode: string; failureCount: number }>(
        `SELECT b.code AS "billerCode", COUNT(*)::int AS "failureCount"
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         JOIN billers b ON b.id = s.biller_id
         WHERE (p.created_at AT TIME ZONE 'UTC')::date = $1::date
           AND p.status IN ('Failed', 'Refunded', 'Rejected')
         GROUP BY b.code
         ORDER BY b.code`,
        [day],
      );
      return {
        date: day,
        ...summary.rows[0],
        failuresPerBiller: failures.rows,
      };
    });
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'View audit logs for money movements and admin actions (FR-25)' })
  @ApiQuery({ name: 'limit', required: false })
  @ApiResponse({ status: 200 })
  async auditLogs(@Query('limit') limit?: string) {
    const max = Math.min(Math.max(Number(limit ?? 50) || 50, 1), 200);
    const { rows } = await this.transaction((q) =>
      q.query(
        `SELECT id, actor_type AS "actorType", action, target_reference AS "targetReference",
                reason, occurred_at AS "occurredAt"
         FROM audit_logs ORDER BY occurred_at DESC, id DESC LIMIT $1`,
        [max],
      ),
    );
    return rows;
  }
}
