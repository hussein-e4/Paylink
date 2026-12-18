import { ConflictError, NotFoundError, RejectedError } from '../common/errors';
import { parsePositiveAmount } from '../common/money';

export interface Query {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export type Transaction = <T>(work: (q: Query) => Promise<T>) => Promise<T>;

export interface Balance {
  available: string;
  held: string;
}

export interface AccountInfo {
  accountId: string;
  walletId: string;
  loginIdentifier: string;
  role: 'customer' | 'agent';
  verificationLevel: 'basic' | 'verified';
  manuallyBlocked: boolean;
  blockedUntil: Date | null;
}

export interface LedgerEntryView {
  id: string;
  paymentId: string | null;
  movementType: string;
  availableDelta: string;
  heldDelta: string;
  fundingMethod: string | null;
  createdAt: Date;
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

  async createCustomer(login: string): Promise<string> {
    const created = await this.createAccount(login, 'customer');
    return created.walletId;
  }

  /** Registers a customer or agent account with a basic verification level and wallet (FR-1). */
  createAccount(login: string, role: 'customer' | 'agent' = 'customer'): Promise<AccountInfo> {
    if (!login || !login.trim()) throw new RejectedError('loginIdentifier is required');
    if (role !== 'customer' && role !== 'agent') {
      throw new RejectedError('role must be customer or agent');
    }
    return this.transaction(async (q) => {
      const existing = await q.query(`SELECT id FROM accounts WHERE login_identifier = $1`, [login.trim()]);
      if (existing.rows.length) throw new ConflictError('Account already exists');

      const { rows } = await q.query<{ account_id: string; wallet_id: string }>(
        `WITH a AS (
           INSERT INTO accounts (login_identifier, role, verification_level)
           VALUES ($1, $2, 'basic') RETURNING id
         ),
         w AS (
           INSERT INTO wallets (account_id) SELECT id FROM a RETURNING id, account_id
         )
         SELECT account_id, id AS wallet_id FROM w`,
        [login.trim(), role],
      );
      await q.query(
        `INSERT INTO audit_logs (actor_account_id, actor_type, action, target_reference, reason)
         VALUES ($1::uuid, $2, 'account.register', $1::text, 'account registered')`,
        [rows[0].account_id, role],
      );
      return {
        accountId: rows[0].account_id,
        walletId: rows[0].wallet_id,
        loginIdentifier: login.trim(),
        role,
        verificationLevel: 'basic',
        manuallyBlocked: false,
        blockedUntil: null,
      };
    });
  }

  async getAccount(accountId: string): Promise<AccountInfo> {
    const { rows } = await this.transaction((q) =>
      q.query<AccountInfo>(
        `SELECT a.id AS "accountId", w.id AS "walletId", a.login_identifier AS "loginIdentifier",
                a.role, a.verification_level AS "verificationLevel",
                a.manually_blocked AS "manuallyBlocked", a.blocked_until AS "blockedUntil"
         FROM accounts a
         JOIN wallets w ON w.account_id = a.id
         WHERE a.id = $1`,
        [accountId],
      ),
    );
    if (!rows[0]) throw new NotFoundError('Account not found');
    return rows[0];
  }

  /** Upgrades a customer or agent to verified verification level (FR-2). */
  async upgradeVerification(accountId: string): Promise<AccountInfo> {
    await this.transaction(async (q) => {
      const { rows } = await q.query(
        `UPDATE accounts SET verification_level = 'verified' WHERE id = $1 RETURNING id`,
        [accountId],
      );
      if (!rows.length) throw new NotFoundError('Account not found');
      await q.query(
        `INSERT INTO audit_logs (actor_account_id, actor_type, action, target_reference, reason)
         VALUES ($1::uuid, 'admin', 'account.verify', $1::text, 'upgraded to verified')`,
        [accountId],
      );
    });
    return this.getAccount(accountId);
  }

  /** Support action to manually block or unblock an account (FR-21). */
  async setBlocked(accountId: string, blocked: boolean, reason = 'support action'): Promise<AccountInfo> {
    await this.transaction(async (q) => {
      const { rows } = await q.query(
        `UPDATE accounts
         SET manually_blocked = $2,
             blocked_until = CASE WHEN $2 THEN blocked_until ELSE NULL END
         WHERE id = $1 RETURNING id`,
        [accountId, blocked],
      );
      if (!rows.length) throw new NotFoundError('Account not found');
      await q.query(
        `INSERT INTO audit_logs (actor_account_id, actor_type, action, target_reference, reason)
         VALUES ($1::uuid, 'support', $2, $1::text, $3)`,
        [accountId, blocked ? 'account.block' : 'account.unblock', reason],
      );
    });
    return this.getAccount(accountId);
  }

  balance(walletId: string): Promise<Balance> {
    return this.transaction(async (q) => {
      const exists = await q.query(`SELECT id FROM wallets WHERE id = $1`, [walletId]);
      if (!exists.rows.length) throw new NotFoundError('Unknown wallet');
      return this.sum(q, walletId);
    });
  }

  transactions(walletId: string): Promise<LedgerEntryView[]> {
    return this.transaction(async (q) => {
      const exists = await q.query(`SELECT id FROM wallets WHERE id = $1`, [walletId]);
      if (!exists.rows.length) throw new NotFoundError('Unknown wallet');
      const { rows } = await q.query<LedgerEntryView>(
        `SELECT id, payment_id AS "paymentId", movement_type AS "movementType",
                available_delta::text AS "availableDelta", held_delta::text AS "heldDelta",
                funding_method AS "fundingMethod", created_at AS "createdAt"
         FROM ledger_entries
         WHERE wallet_id = $1
         ORDER BY created_at DESC, id DESC`,
        [walletId],
      );
      return rows;
    });
  }

  topUp(
    walletId: string,
    amount: string,
    key: string,
    fundingMethod: 'card' | 'agent_cash' = 'card',
  ): Promise<void> {
    const normalized = parsePositiveAmount(amount).toFixed(2);
    return this.transaction(async (q) => {
      await this.lock(q, walletId);
      await this.move(q, walletId, null, 'topup', normalized, '0', key, fundingMethod);
    });
  }

  /** Credits agent commission once when a payment completes (FR-17). */
  creditCommission(
    paymentId: string,
    agentWalletId: string,
    amount: string,
    rateApplied: string,
  ): Promise<void> {
    const normalized = parsePositiveAmount(amount).toFixed(2);
    return this.transaction(async (q) => {
      const inserted = await q.query<{ id: string }>(
        `INSERT INTO commissions (payment_id, agent_wallet_id, rate_applied, amount)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (payment_id) DO NOTHING RETURNING id`,
        [paymentId, agentWalletId, rateApplied, normalized],
      );
      if (!inserted.rows[0]) return;
      await this.lock(q, agentWalletId);
      await this.move(
        q,
        agentWalletId,
        paymentId,
        'commission',
        normalized,
        '0',
        `commission:${paymentId}`,
      );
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
    fundingMethod: string | null = null,
  ): Promise<void> {
    await q.query(
      `WITH entry AS (
         INSERT INTO ledger_entries
           (wallet_id, payment_id, movement_type, available_delta, held_delta, funding_method, movement_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (movement_key) DO NOTHING RETURNING id)
       INSERT INTO audit_logs (ledger_entry_id, actor_type, action, target_reference, reason)
       SELECT id, 'system', $3, $7::text, 'wallet movement' FROM entry`,
      [walletId, paymentId, type, available, held, fundingMethod, key],
    );
  }
}
