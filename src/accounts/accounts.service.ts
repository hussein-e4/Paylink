import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { RegisterAccountDto, TopupWalletDto, UpgradeAccountDto } from './accounts.dto';

@Injectable()
export class AccountsService {
  private readonly pool: Pool;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required');
    }
    this.pool = new Pool({ connectionString });
  }

  async register(dto: RegisterAccountDto) {
    const role = dto.role ?? 'customer';
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const accRes = await client.query(
        `INSERT INTO accounts (login_identifier, role, verification_level)
         VALUES ($1, $2, 'basic')
         RETURNING id, login_identifier, role, verification_level, status`,
        [dto.loginIdentifier, role],
      );
      const account = accRes.rows[0];
      const walletRes = await client.query(
        `INSERT INTO wallets (account_id)
         VALUES ($1)
         RETURNING id`,
        [account.id],
      );
      await client.query('COMMIT');
      return {
        accountId: account.id,
        walletId: walletRes.rows[0].id,
        loginIdentifier: account.login_identifier,
        role: account.role,
        verificationLevel: account.verification_level,
        status: account.status,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async upgrade(accountId: string, dto: UpgradeAccountDto) {
    const res = await this.pool.query(
      `UPDATE accounts
       SET verification_level = $2
       WHERE id = $1
       RETURNING id, verification_level`,
      [accountId, dto.verificationLevel],
    );
    if (res.rowCount === 0) {
      throw new NotFoundException('Account not found');
    }
    return {
      accountId: res.rows[0].id,
      verificationLevel: res.rows[0].verification_level,
    };
  }

  async topup(walletId: string, idempotencyKey: string, dto: TopupWalletDto) {
    const amountNum = Number(dto.amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new BadRequestException('Invalid topup amount');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT id FROM ledger_entries WHERE movement_key = $1`,
        [idempotencyKey],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        await client.query('COMMIT');
        return { walletId, idempotent: true };
      }

      const wRes = await client.query(`SELECT id FROM wallets WHERE id = $1`, [walletId]);
      if (wRes.rowCount === 0) {
        throw new NotFoundException('Wallet not found');
      }

      await client.query(
        `INSERT INTO ledger_entries (wallet_id, movement_type, available_delta, held_delta, movement_key)
         VALUES ($1, 'topup', $2, 0, $3)`,
        [walletId, amountNum, idempotencyKey],
      );
      await client.query('COMMIT');
      return { walletId, amount: amountNum.toFixed(2), idempotent: false };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async statement(walletId: string) {
    const wRes = await this.pool.query(`SELECT id FROM wallets WHERE id = $1`, [walletId]);
    if (wRes.rowCount === 0) {
      throw new NotFoundException('Wallet not found');
    }

    const entriesRes = await this.pool.query(
      `SELECT id, movement_type, available_delta, held_delta, movement_key, created_at
       FROM ledger_entries
       WHERE wallet_id = $1
       ORDER BY created_at DESC`,
      [walletId],
    );

    const balRes = await this.pool.query(
      `SELECT
         COALESCE(SUM(available_delta), 0) AS available_balance,
         COALESCE(SUM(held_delta), 0) AS held_balance
       FROM ledger_entries
       WHERE wallet_id = $1`,
      [walletId],
    );

    return {
      walletId,
      availableBalance: Number(balRes.rows[0].available_balance).toFixed(2),
      heldBalance: Number(balRes.rows[0].held_balance).toFixed(2),
      entries: entriesRes.rows,
    };
  }
}
