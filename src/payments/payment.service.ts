import { Decimal } from 'decimal.js';
import { ConflictError, NotFoundError, RejectedError } from '../common/errors';
import { parsePositiveAmount } from '../common/money';
import { calculateFee } from '../fees/fees';
import { BillerKind, feeConfig, FeeConfig } from '../fees/fee.config';
import { Query, Transaction, WalletService } from '../wallet/wallet.service';
import { PaymentState, transition } from './payment-state';
import {
  Check, Rejection, runChecks, singleLimit, blockedAccount, velocity, dailyLimit,
} from './fraud-checks';

export interface PaymentRequest {
  initiatorAccountId: string;
  payerWalletId: string;
  billerServiceId: string;
  serviceInputs: Record<string, unknown>;
  amount: string;
}

export interface PaymentResult {
  reference: string;
  status: PaymentState;
}

export interface PaymentView extends PaymentResult {
  amount: string;
  fee: string;
  total: string;
  failureReason: string | null;
}

/** What the payment flow needs to know about a biller service. */
export interface ServiceInfo {
  billerId: string;
  billerCode: string;
  kind: BillerKind;
  active: boolean;
  requiredInputs: string[];
}

type Outcome = { id: string; existing: boolean } | { rejection: Rejection };

export class PaymentService {
  private readonly checks: Check[] = [singleLimit, blockedAccount, velocity, dailyLimit];

  constructor(
    private readonly transaction: Transaction,
    private readonly wallets: WalletService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Loads the biller service, or throws 404 if it does not exist. */
  async service(billerServiceId: string): Promise<ServiceInfo> {
    return this.transaction((q) => this.loadService(q, billerServiceId));
  }

  /** Fee for an amount on a service kind, as a 2-decimal string (honouring dynamic settings and promotions). */
  async feeFor(kind: BillerKind, amount: string, billerId?: string): Promise<string> {
    const valid = parsePositiveAmount(amount).toFixed(2);
    const now = this.now();
    const cfg = await this.transaction((q) => this.loadFeeConfig(q, kind, billerId, now));
    return calculateFee(kind, valid, cfg, now).toFixed(2);
  }

  /**
   * Same idempotency key from the same account returns the original payment.
   * The account row is locked, so simultaneous requests are handled one by one.
   */
  async initiate(key: string, req: PaymentRequest): Promise<PaymentResult> {
    if (!req?.initiatorAccountId || !req.payerWalletId || !req.billerServiceId) {
      throw new RejectedError('initiatorAccountId, payerWalletId and billerServiceId are required');
    }
    if (!req.serviceInputs || typeof req.serviceInputs !== 'object' || Array.isArray(req.serviceInputs)) {
      throw new RejectedError('serviceInputs must be an object');
    }
    const normalizedAmount = parsePositiveAmount(req.amount).toFixed(2);
    const fingerprint = JSON.stringify([
      req.initiatorAccountId,
      req.payerWalletId,
      req.billerServiceId,
      req.serviceInputs,
      normalizedAmount,
    ]);
    const now = this.now();

    const outcome = await this.transaction<Outcome>(async (q) => {
      const account = await q.query(
        `SELECT id FROM accounts WHERE id = $1 FOR UPDATE`, [req.initiatorAccountId]);
      if (!account.rows.length) throw new NotFoundError('Unknown account');

      const existing = await q.query<{ id: string; request_fingerprint: string }>(
        `SELECT id, request_fingerprint FROM payments
         WHERE initiator_account_id = $1 AND idempotency_key = $2`,
        [req.initiatorAccountId, key],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_fingerprint !== fingerprint) {
          throw new ConflictError('Idempotency key reused with a different request');
        }
        return { id: existing.rows[0].id, existing: true };
      }

      const service = await this.loadService(q, req.billerServiceId);
      if (!service.active) return { rejection: { message: 'Biller service is disabled' } };

      const rejection = await runChecks(this.checks, {
        q,
        initiatorAccountId: req.initiatorAccountId,
        billerServiceId: req.billerServiceId,
        amount: normalizedAmount,
        now,
      });
      if (rejection) return { rejection };

      const cfg = await this.loadFeeConfig(q, service.kind, service.billerId, now);
      const fee = calculateFee(service.kind, normalizedAmount, cfg, now).toFixed(2);
      const total = new Decimal(normalizedAmount).plus(fee).toFixed(2);
      const inserted = await q.query<{ id: string }>(
        `INSERT INTO payments (reference, initiator_account_id, payer_wallet_id,
           biller_service_id, idempotency_key, request_fingerprint, service_inputs,
           amount, fee, total, status, created_at)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, 'Initiated', $10)
         RETURNING id`,
        [
          req.initiatorAccountId,
          req.payerWalletId,
          req.billerServiceId,
          key,
          fingerprint,
          JSON.stringify(req.serviceInputs),
          normalizedAmount,
          fee,
          total,
          now,
        ],
      );
      await q.query(
        `INSERT INTO payment_status_history (payment_id, from_status, to_status, reason)
         VALUES ($1, NULL, 'Initiated', 'payment created')`,
        [inserted.rows[0].id],
      );
      return { id: inserted.rows[0].id, existing: false };
    });

    if ('rejection' in outcome) {
      // Saved in its own transaction, so the block survives the rejection.
      if (outcome.rejection.blockUntil) {
        const until = outcome.rejection.blockUntil;
        await this.transaction((q) =>
          q.query(`UPDATE accounts SET blocked_until = $2 WHERE id = $1`,
            [req.initiatorAccountId, until]),
        );
      }
      throw new RejectedError(outcome.rejection.message);
    }
    const id = outcome.id;

    // A repeated request returns the original result; it never holds money again
    // (e.g. a payment rejected for insufficient funds stays rejected after a top-up).
    const current = await this.current(id);
    if (outcome.existing && current.status !== 'Initiated') return current;

    try {
      // Hold is idempotent: a repeated call for the same payment does nothing.
      await this.wallets.hold(id);
    } catch (err) {
      await this.move(id, 'Rejected', (err as Error).message);
      throw err;
    }
    await this.move(id, 'FundsHeld', 'funds held');
    return this.current(id);
  }

  /** Returns the payment's public fields, or null if the reference is unknown. */
  async findByReference(reference: string): Promise<PaymentView | null> {
    const { rows } = await this.transaction((q) =>
      q.query<PaymentView>(
        `SELECT reference, status, amount::text, fee::text, total::text,
                failure_reason AS "failureReason"
         FROM payments WHERE reference = $1`,
        [reference],
      ),
    );
    return rows[0] ?? null;
  }

  /** Moves a payment to a new state, only if the state machine allows it. */
  moveTo(paymentId: string, to: PaymentState): Promise<void> {
    return this.move(paymentId, to, 'manual');
  }

  /**
   * Moves the payment to `to` only if it is currently in one of `from`.
   * Returns false when another request already moved it, so callbacks,
   * retries and duplicate requests act at most once.
   */
  advance(paymentId: string, from: PaymentState[], to: PaymentState, reason: string): Promise<boolean> {
    return this.transaction(async (q) => {
      const status = await this.lockStatus(q, paymentId);
      if (!from.includes(status)) return false;
      await this.write(q, paymentId, status, to, reason);
      return true;
    });
  }

  private async current(id: string): Promise<PaymentResult> {
    const { rows } = await this.transaction((q) =>
      q.query<PaymentResult>(`SELECT reference, status FROM payments WHERE id = $1`, [id]),
    );
    return rows[0];
  }

  private async loadService(q: Query, billerServiceId: string): Promise<ServiceInfo> {
    const { rows } = await q.query<{
      biller_id: string; biller_code: string; kind: BillerKind; active: boolean; required_inputs: unknown;
    }>(
      `SELECT b.id AS biller_id, b.code AS biller_code, b.kind,
              (b.is_active AND s.is_active) AS active, s.required_inputs
       FROM biller_services s JOIN billers b ON b.id = s.biller_id WHERE s.id = $1`,
      [billerServiceId],
    );
    if (!rows[0]) throw new NotFoundError('Unknown biller service');
    const inputs = rows[0].required_inputs;
    return {
      billerId: rows[0].biller_id,
      billerCode: rows[0].biller_code,
      kind: rows[0].kind,
      active: rows[0].active,
      requiredInputs: Array.isArray(inputs) ? inputs.map(String) : [],
    };
  }

  private async loadFeeConfig(
    q: Query,
    kind: BillerKind,
    billerId: string | undefined,
    now: Date,
  ): Promise<FeeConfig> {
    const setting = await q.query<{ setting_value: Partial<FeeConfig> }>(
      `SELECT setting_value FROM system_settings WHERE setting_key = 'fee_config'`,
    );
    const merged: FeeConfig = { ...feeConfig, ...setting.rows[0]?.setting_value };
    if (billerId) {
      const promo = await q.query<{ starts_at: Date; ends_at: Date }>(
        `SELECT starts_at, ends_at FROM promotions
         WHERE biller_id = $1 AND starts_at <= $2 AND ends_at >= $2
         LIMIT 1`,
        [billerId, now],
      );
      if (promo.rows[0]) {
        merged.promotion = {
          kind,
          start: new Date(promo.rows[0].starts_at),
          end: new Date(promo.rows[0].ends_at),
        };
      }
    }
    return merged;
  }

  private move(paymentId: string, to: PaymentState, reason: string): Promise<void> {
    return this.transaction(async (q) => {
      const from = await this.lockStatus(q, paymentId);
      if (from === to) return; // repeated call: nothing changes
      await this.write(q, paymentId, from, to, reason);
    });
  }

  private async lockStatus(q: Query, paymentId: string): Promise<PaymentState> {
    const { rows } = await q.query<{ status: PaymentState }>(
      `SELECT status FROM payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    if (!rows[0]) throw new NotFoundError('Unknown payment');
    return rows[0].status;
  }

  private async write(
    q: Query, paymentId: string, from: PaymentState, to: PaymentState, reason: string,
  ): Promise<void> {
    transition(from, to); // throws "Illegal transition" if not allowed
    await q.query(`UPDATE payments SET status = $2 WHERE id = $1`, [paymentId, to]);
    await q.query(
      `INSERT INTO payment_status_history (payment_id, from_status, to_status, reason)
       VALUES ($1, $2, $3, $4)`,
      [paymentId, from, to, reason],
    );
  }
}
