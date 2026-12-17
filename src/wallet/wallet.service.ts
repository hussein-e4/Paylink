import { ConflictError, NotFoundError, RejectedError } from '../common/errors';

export interface Query {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export type Transaction = <T>(work: (q: Query) => Promise<T>) => Promise<T>;

export interface Balance {
  available: string;
  held: string;
}

interface Hold {
  wallet_id: string;
  amount: string;
  status: 'active' | 'captured' | 'released';
}

/** Money leaving the available balance is written as a negative amount. */
const negate = (amount: string) => `-${amount}`;

const sumSql = `SELECT COALESCE(SUM(available_delta), 0)::numeric(14,2)::text AS available,
  COALESCE(SUM(held_delta), 0)::numeric(14,2)::text AS held
  FROM ledger_entries WHERE wallet_id = $1`;

export class WalletService {
  constructor(private readonly transaction: Transaction) {}

  createCustomer(login: string): Promise<string> {
    return this.transaction(async (q) => {
      const { rows } = await q.query<{ id: string }>(
        `WITH a AS (INSERT INTO accounts (login_identifier, role, verification_level)
           VALUES ($1, 'customer', 'basic') RETURNING id)
         INSERT INTO wallets (account_id) SELECT id FROM a RETURNING id`,
        [login],
      );
      return rows[0].id;
    });
  }

  balance(walletId: string): Promise<Balance> {
    return this.transaction((q) => this.sum(q, walletId));
  }

  topUp(walletId: string, amount: string, key: string): Promise<void> {
    return this.transaction(async (q) => {
      await this.lock(q, walletId);
      await this.move(q, walletId, null, 'topup', amount, '0', key);
    });
  }

  hold(paymentId: string): Promise<void> {
    return this.transaction(async (q) => {
      const { rows } = await q.query<{ wallet_id: string; total: string }>(
        `SELECT payer_wallet_id AS wallet_id, total::text FROM payments WHERE id = $1`,
        [paymentId],
      );
      if (!rows[0]) throw new NotFoundError('Unknown payment');
      const { wallet_id, total } = rows[0];
      // The lock makes competing holds on one wallet run one after another.
      await this.lock(q, wallet_id);
      const existing = await this.findHold(q, paymentId);
      if (existing) {
        if (existing.status === 'active') return;
        throw new ConflictError('Hold already resolved');
      }
      const enough = await q.query<{ ok: boolean }>(
        `SELECT $1::numeric >= $2::numeric AS ok`,
        [(await this.sum(q, wallet_id)).available, total],
      );
      if (!enough.rows[0].ok) throw new RejectedError('Insufficient funds');
      await q.query(
        `INSERT INTO holds (payment_id, amount, status) VALUES ($1, $2, 'active')`,
        [paymentId, total],
      );
      await this.move(q, wallet_id, paymentId, 'hold', negate(total), total, `hold:${paymentId}`);
    });
  }

  capture(paymentId: string): Promise<void> {
    return this.resolve(paymentId, 'captured');
  }

  release(paymentId: string): Promise<void> {
    return this.resolve(paymentId, 'released');
  }

  private resolve(paymentId: string, to: 'captured' | 'released'): Promise<void> {
    return this.transaction(async (q) => {
      const found = await this.findHold(q, paymentId);
      if (!found) throw new ConflictError('No active hold');
      await this.lock(q, found.wallet_id);
      // Read again: another transaction may have resolved it before the lock.
      const hold = (await this.findHold(q, paymentId))!;
      if (hold.status === to) return;
      if (hold.status !== 'active') throw new ConflictError('No active hold');
      await q.query(
        `UPDATE holds SET status = $2, resolved_at = now() WHERE payment_id = $1`,
        [paymentId, to],
      );
      const back = to === 'released' ? hold.amount : '0';
      await this.move(q, hold.wallet_id, paymentId, to, back, negate(hold.amount), `${to}:${paymentId}`);
    });
  }

  private async lock(q: Query, walletId: string): Promise<void> {
    const { rows } = await q.query(`SELECT id FROM wallets WHERE id = $1 FOR UPDATE`, [walletId]);
    if (!rows.length) throw new NotFoundError('Unknown wallet');
  }

  private async sum(q: Query, walletId: string): Promise<Balance> {
    return (await q.query<Balance>(sumSql, [walletId])).rows[0];
  }

  private async findHold(q: Query, paymentId: string): Promise<Hold | undefined> {
    const { rows } = await q.query<Hold>(
      `SELECT p.payer_wallet_id AS wallet_id, h.amount::text, h.status
       FROM holds h JOIN payments p ON p.id = h.payment_id WHERE h.payment_id = $1`,
      [paymentId],
    );
    return rows[0];
  }

  /** Writes one ledger entry and its audit record; a repeated key does nothing. */
  private async move(
    q: Query,
    walletId: string,
    paymentId: string | null,
    type: string,
    available: string,
    held: string,
    key: string,
  ): Promise<void> {
    await q.query(
      `WITH entry AS (
         INSERT INTO ledger_entries
           (wallet_id, payment_id, movement_type, available_delta, held_delta, movement_key)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (movement_key) DO NOTHING RETURNING id)
       INSERT INTO audit_logs (ledger_entry_id, actor_type, action, target_reference, reason)
       SELECT id, 'system', $3, $6::text, 'wallet movement' FROM entry`,
      [walletId, paymentId, type, available, held, key],
    );
  }
}
