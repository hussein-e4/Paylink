import { Decimal } from 'decimal.js';
import { Query } from '../wallet/wallet.service';

export interface CheckContext {
  q: Query;
  initiatorAccountId: string;
  billerServiceId: string;
  amount: string;
  now: Date;
}

export interface Rejection {
  message: string;
  blockUntil?: Date;
}

/** One rule in the chain. Returns a rejection, or null to let the payment continue. */
export type Check = (ctx: CheckContext) => Promise<Rejection | null>;

export const DAILY_LIMITS = { basic: '5000.00', verified: '30000.00' } as const;
export const VELOCITY = { maxPayments: 5, windowMs: 60_000, blockMs: 10 * 60_000 } as const;

/** Chain of Responsibility: the first rule that rejects stops the chain. */
export async function runChecks(checks: Check[], ctx: CheckContext): Promise<Rejection | null> {
  for (const check of checks) {
    const rejection = await check(ctx);
    if (rejection) return rejection;
  }
  return null;
}

export const singleLimit: Check = async ({ q, billerServiceId, amount }) => {
  const { rows } = await q.query<{ min: string; max: string }>(
    `SELECT min_amount::text AS min, max_amount::text AS max
     FROM biller_services WHERE id = $1`,
    [billerServiceId],
  );
  if (new Decimal(amount).lt(rows[0].min)) return { message: 'Amount below minimum' };
  if (new Decimal(amount).gt(rows[0].max)) return { message: 'Amount above single payment limit' };
  return null;
};

export const blockedAccount: Check = async ({ q, initiatorAccountId, now }) => {
  const { rows } = await q.query<{ manually_blocked: boolean; blocked_until: Date | null }>(
    `SELECT manually_blocked, blocked_until FROM accounts WHERE id = $1`,
    [initiatorAccountId],
  );
  if (rows[0].manually_blocked) return { message: 'Account is blocked' };
  if (rows[0].blocked_until && rows[0].blocked_until > now) {
    return { message: 'Account is temporarily blocked' };
  }
  return null;
};

export const velocity: Check = async ({ q, initiatorAccountId, now }) => {
  const since = new Date(now.getTime() - VELOCITY.windowMs);
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM payments
     WHERE initiator_account_id = $1 AND created_at > $2`,
    [initiatorAccountId, since],
  );
  if (rows[0].n >= VELOCITY.maxPayments) {
    return {
      message: 'Too many payments: account blocked for 10 minutes',
      blockUntil: new Date(now.getTime() + VELOCITY.blockMs),
    };
  }
  return null;
};

export const dailyLimit: Check = async ({ q, initiatorAccountId, amount, now }) => {
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const acct = await q.query<{ verification_level: string | null }>(
    `SELECT verification_level FROM accounts WHERE id = $1`,
    [initiatorAccountId],
  );
  const limit = acct.rows[0].verification_level === 'verified'
    ? DAILY_LIMITS.verified
    : DAILY_LIMITS.basic;
  const { rows } = await q.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total FROM payments
     WHERE initiator_account_id = $1 AND created_at >= $2 AND status <> 'Rejected'`,
    [initiatorAccountId, startOfDay],
  );
  if (new Decimal(rows[0].total).plus(amount).gt(limit)) {
    return { message: 'Daily limit exceeded' };
  }
  return null;
};
