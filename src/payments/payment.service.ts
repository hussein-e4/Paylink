import { calculateFee } from '../fees/fees';
import { feeConfig } from '../fees/fee.config';
import { Decimal } from 'decimal.js';
import { Transaction, WalletService } from '../wallet/wallet.service';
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

type Outcome = { id: string } | { rejection: Rejection };

export class PaymentService {
  private readonly checks: Check[] = [singleLimit, blockedAccount, velocity, dailyLimit];

  constructor(
    private readonly transaction: Transaction,
    private readonly wallets: WalletService,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Same idempotency key from the same account returns the original payment.
   * The account row is locked, so simultaneous requests are handled one by one.
   */
  async initiate(key: string, req: PaymentRequest): Promise<PaymentResult> {
    const fingerprint = JSON.stringify([
      req.initiatorAccountId,
      req.payerWalletId,
      req.billerServiceId,
      req.serviceInputs,
      req.amount,
    ]);
    // Shortcut: the biller kind is fixed to 'electricity' until the Biller Catalog
    // module exists. Replace with the service's real kind in the next step.
    const fee = calculateFee('electricity', req.amount, feeConfig, new Date()).toFixed(2);
    const total = new Decimal(req.amount).plus(fee).toFixed(2);
    const now = this.now();

    const outcome = await this.transaction<Outcome>(async (q) => {
      await q.query(`SELECT id FROM accounts WHERE id = $1 FOR UPDATE`, [req.initiatorAccountId]);

      const existing = await q.query<{ id: string; request_fingerprint: string }>(
        `SELECT id, request_fingerprint FROM payments
         WHERE initiator_account_id = $1 AND idempotency_key = $2`,
        [req.initiatorAccountId, key],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].request_fingerprint !== fingerprint) {
          throw new Error('Idempotency key reused with a different request');
        }
        return { id: existing.rows[0].id };
      }

      const rejection = await runChecks(this.checks, {
        q,
        initiatorAccountId: req.initiatorAccountId,
        billerServiceId: req.billerServiceId,
        amount: req.amount,
        now,
      });
      if (rejection) return { rejection };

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
          req.amount,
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
      return { id: inserted.rows[0].id };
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
      throw new Error(outcome.rejection.message);
    }
    const id = outcome.id;

    try {
      // Hold is idempotent: a repeated call for the same payment does nothing.
      await this.wallets.hold(id);
    } catch (err) {
      await this.move(id, 'Rejected', (err as Error).message);
      throw err;
    }
    await this.move(id, 'FundsHeld', 'funds held');

    const { rows } = await this.transaction((q) =>
      q.query<{ reference: string; status: PaymentState }>(
        `SELECT reference, status FROM payments WHERE id = $1`,
        [id],
      ),
    );
    return rows[0];
  }

  /** Returns the payment's public fields, or null if the reference is unknown. */
  async findByReference(reference: string) {
    const { rows } = await this.transaction((q) =>
      q.query<{ reference: string; status: PaymentState; amount: string; fee: string; total: string }>(
        `SELECT reference, status, amount::text, fee::text, total::text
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

  private move(paymentId: string, to: PaymentState, reason: string): Promise<void> {
    return this.transaction(async (q) => {
      const { rows } = await q.query<{ status: PaymentState }>(
        `SELECT status FROM payments WHERE id = $1 FOR UPDATE`,
        [paymentId],
      );
      const from = rows[0].status;
      if (from === to) return; // repeated call: nothing changes
      transition(from, to); // throws "Illegal transition" if not allowed
      await q.query(`UPDATE payments SET status = $2 WHERE id = $1`, [paymentId, to]);
      await q.query(
        `INSERT INTO payment_status_history (payment_id, from_status, to_status, reason)
         VALUES ($1, $2, $3, $4)`,
        [paymentId, from, to, reason],
      );
    });
  }
}
