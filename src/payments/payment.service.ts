import { calculateFee } from '../fees/fees';
import { feeConfig } from '../fees/fee.config';
import { Decimal } from 'decimal.js';
import { Transaction, WalletService } from '../wallet/wallet.service';

export interface PaymentRequest {
  initiatorAccountId: string;
  payerWalletId: string;
  billerServiceId: string;
  serviceInputs: Record<string, unknown>;
  amount: string;
}

export interface PaymentResult {
  reference: string;
  status: string;
}

export class PaymentService {
  constructor(
    private readonly transaction: Transaction,
    private readonly wallets: WalletService,
  ) {}

  /**
   * Same idempotency key from the same account returns the original payment.
   * The unique constraint on (initiator_account_id, idempotency_key) makes two
   * simultaneous requests create one payment.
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

    const id = await this.transaction(async (q) => {
      const inserted = await q.query<{ id: string }>(
        `INSERT INTO payments (reference, initiator_account_id, payer_wallet_id,
           biller_service_id, idempotency_key, request_fingerprint, service_inputs,
           amount, fee, total, status)
         VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, 'Initiated')
         ON CONFLICT (initiator_account_id, idempotency_key) DO NOTHING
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
        ],
      );
      if (inserted.rows[0]) return inserted.rows[0].id;

      const { rows } = await q.query<{ id: string; request_fingerprint: string }>(
        `SELECT id, request_fingerprint FROM payments
         WHERE initiator_account_id = $1 AND idempotency_key = $2`,
        [req.initiatorAccountId, key],
      );
      if (rows[0].request_fingerprint !== fingerprint) {
        throw new Error('Idempotency key reused with a different request');
      }
      return rows[0].id;
    });

    // Hold is idempotent: a repeated call for the same payment does nothing.
    await this.wallets.hold(id);

    const { rows } = await this.transaction((q) =>
      q.query<{ reference: string; status: string }>(
        `SELECT reference, status FROM payments WHERE id = $1`,
        [id],
      ),
    );
    return rows[0];
  }
}
