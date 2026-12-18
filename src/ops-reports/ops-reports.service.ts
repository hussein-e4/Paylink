import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { CommissionPreviewDto, SuspendAccountDto } from './ops-reports.dto';

@Injectable()
export class OpsReportsService {
  private readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required');
    }
    this.pool = new Pool({ connectionString });
  }

  async searchAccounts(query: string) {
    const q = `%${(query ?? '').trim()}%`;
    const res = await this.pool.query(
      `SELECT id, login_identifier, role, verification_level, status, created_at
       FROM accounts
       WHERE id::text ILIKE $1 OR login_identifier ILIKE $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [q],
    );
    return { items: res.rows };
  }

  async suspendAccount(accountId: string, dto: SuspendAccountDto) {
    const res = await this.pool.query(
      `UPDATE accounts
       SET status = 'suspended'
       WHERE id = $1
       RETURNING id, login_identifier, role, status`,
      [accountId],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('Account not found');
    }
    return { ...res.rows[0], reason: dto.reason ?? 'support_action' };
  }

  calculateAgentCommission(dto: CommissionPreviewDto) {
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Invalid amount');
    }
    const envRate = Number(process.env.AGENT_COMMISSION_RATE ?? '0.4');
    const rate = dto.rate ?? (Number.isFinite(envRate) ? envRate : 0.4);
    const commission = Number((amount * rate).toFixed(2));
    return {
      amount: amount.toFixed(2),
      rate,
      commission: commission.toFixed(2),
    };
  }

  async dailySummary(date?: string) {
    const targetDate = date ?? new Date().toISOString().slice(0, 10);
    const res = await this.pool.query(
      `SELECT
         COUNT(*)::int AS total_payments,
         COALESCE(SUM(amount), 0) AS total_volume
       FROM payments
       WHERE created_at::date = $1::date`,
      [targetDate],
    );
    return {
      date: targetDate,
      totalPayments: res.rows[0].total_payments,
      totalVolume: Number(res.rows[0].total_volume).toFixed(2),
    };
  }
}
