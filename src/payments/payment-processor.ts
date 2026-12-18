import { Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { NotFoundError, RejectedError, UnavailableError } from '../common/errors';
import { EventBus, InProcessEventBus } from '../events/event-bus';
import {
  BillerInputError, BillerProtocolError, BillerUnreachableError, PayOutcome, QueryOutcome,
} from '../billers/biller-adapter';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { BillerConfig } from '../billers/biller.config';
import { withTimeout } from '../billers/timeout';
import { Transaction, WalletService } from '../wallet/wallet.service';
import { PaymentState } from './payment-state';
import { PaymentRequest, PaymentService, ServiceInfo } from './payment.service';

export interface PayResponse {
  reference: string;
  status: PaymentState;
  message: string;
  failureReason: string | null;
}

export interface InquiryResult {
  amount: string;
  fee: string;
  total: string;
  customerName?: string;
}

export type CallbackResult = { status: 'applied' | 'duplicate' | 'ignored' };

/** What the customer is told for each state. */
export const STATUS_MESSAGES: Record<PaymentState, string> = {
  Initiated: 'Payment created',
  FundsHeld: 'Funds held, sending to the biller',
  SentToBiller: 'Payment sent to the biller, waiting for its confirmation',
  Completed: 'Payment completed',
  Rejected: 'Payment rejected',
  Failed: 'Payment failed',
  Unknown: 'Payment is being processed. Your money is held and is returned only if the biller did not receive it',
  Refunded: 'Payment failed and the money was returned to your wallet',
};

interface PaymentRow {
  id: string;
  reference: string;
  status: PaymentState;
  amount: string;
  fee: string;
  initiator_account_id: string;
  service_inputs: Record<string, unknown>;
  retry_count: number;
  sent_at: Date | null;
  biller_code: string;
}

const AGENT_COMMISSION_RATE = '0.40';

/**
 * Orchestrates steps 5-7 of a payment: hold, call the biller through its adapter,
 * then complete, fail and refund, or leave the payment Unknown for re-queries.
 */
export class PaymentProcessor {
  private readonly logger = new Logger(PaymentProcessor.name);

  constructor(
    private readonly transaction: Transaction,
    private readonly payments: PaymentService,
    private readonly wallets: WalletService,
    private readonly billers: BillerAdapterFactory,
    private readonly config: BillerConfig,
    private readonly now: () => Date = () => new Date(),
    private readonly bus: EventBus = new InProcessEventBus(),
  ) {}

  /** Bill inquiry (FR-8): amount from the biller, plus fee and total. */
  async inquire(
    billerServiceId: string,
    inputs: Record<string, unknown>,
    amount?: string,
  ): Promise<InquiryResult> {
    const service = await this.usableService(billerServiceId, inputs);
    const adapter = this.billers.get(service.billerCode);
    let bill;
    try {
      bill = await withTimeout(this.config.timeoutMs, (s) => adapter.inquire(inputs, s));
    } catch (error) {
      if (error instanceof BillerInputError) throw new RejectedError(error.message);
      throw new UnavailableError(`Biller ${service.billerCode} is not available, try again later`);
    }
    const due = bill.amount ?? amount;
    if (!due) throw new RejectedError('amount is required for this service');
    const fee = await this.payments.feeFor(service.kind, due, service.billerId);
    return {
      amount: new Decimal(due).toFixed(2),
      fee,
      total: new Decimal(due).plus(fee).toFixed(2),
      customerName: bill.customerName,
    };
  }

  /** Pays a bill (FR-9). A repeated idempotency key returns the first result. */
  async pay(key: string, req: PaymentRequest): Promise<PayResponse> {
    // Checked before any money moves, so a bad request never leaves a hold behind.
    const service = await this.usableService(req.billerServiceId, req.serviceInputs);
    this.billers.get(service.billerCode);

    const held = await this.payments.initiate(key, req);
    if (held.status === 'FundsHeld') await this.dispatch(held.reference);
    return this.view(held.reference);
  }

  /** Sends a FundsHeld payment to its biller. Only one caller wins the payment. */
  async dispatch(reference: string): Promise<void> {
    const p = await this.load(reference);
    const won = await this.payments.advance(p.id, ['FundsHeld'], 'SentToBiller', 'request sent to biller');
    if (!won) return;
    await this.transaction((q) =>
      q.query(`UPDATE payments SET sent_at = $2 WHERE id = $1`, [p.id, this.now()]));

    const adapter = this.billers.get(p.biller_code);
    let outcome: PayOutcome;
    try {
      outcome = await withTimeout(this.config.timeoutMs, (signal) =>
        adapter.pay({ reference, inputs: p.service_inputs, amount: p.amount }, signal));
    } catch (error) {
      if (error instanceof BillerUnreachableError) {
        // The request never left PayLink, so the biller surely has no payment.
        outcome = { kind: 'refused', code: 'BILLER_UNREACHABLE', reason: 'Biller is unavailable, please try again later' };
      } else if (error instanceof BillerInputError) {
        outcome = { kind: 'refused', code: 'INVALID_INPUT', reason: error.message };
      } else {
        // Timeout or a reply we cannot trust: the biller may have the payment.
        await this.record(p.id, 'payment', `unknown: ${(error as Error).message}`);
        await this.markUnknown(p.id, (error as Error).message);
        return;
      }
    }
    await this.record(p.id, 'payment', this.describe(outcome), this.billerRef(outcome));
    await this.apply(p.id, outcome, 'biller answer');
  }

  /** Asynchronous answer from a biller (FR-14). Duplicates are ignored and logged. */
  async handleCallback(billerCode: string, body: unknown): Promise<CallbackResult> {
    const adapter = this.billers.get(billerCode);
    if (!adapter.parseCallback) throw new NotFoundError(`Biller ${billerCode} does not use callbacks`);
    let event;
    try {
      event = adapter.parseCallback(body);
    } catch (error) {
      if (error instanceof BillerProtocolError) throw new RejectedError(error.message);
      throw error;
    }
    const p = await this.load(event.reference);
    if (p.biller_code !== billerCode) throw new RejectedError('Payment belongs to another biller');

    const fresh = await this.record(
      p.id, 'callback', this.describe(event.outcome), this.billerRef(event.outcome),
      `${billerCode}:${event.eventId}`);
    if (!fresh) {
      this.logger.warn(`Duplicate callback ${event.eventId} for ${event.reference} ignored`);
      return { status: 'duplicate' };
    }
    const applied = await this.apply(p.id, event.outcome, 'callback');
    if (!applied) {
      const now = await this.load(event.reference);
      this.logger.warn(`Callback ${event.eventId} ignored: payment ${event.reference} is ${now.status}`);
      return { status: 'ignored' };
    }
    return { status: 'applied' };
  }

  /**
   * Re-queries an Unknown payment (FR-13). After the last scheduled try the
   * payment stays Unknown and waits for reconciliation; it is never refunded blindly.
   */
  async requery(reference: string): Promise<void> {
    const p = await this.load(reference);
    if (p.status !== 'Unknown') return;
    const attempt = p.retry_count + 1;

    let outcome: QueryOutcome | null = null;
    try {
      const adapter = this.billers.get(p.biller_code);
      outcome = await withTimeout(this.config.timeoutMs, (s) => adapter.query(reference, s));
    } catch (error) {
      this.logger.warn(`Re-query ${attempt} of ${reference} failed: ${(error as Error).message}`);
    }
    await this.record(p.id, 'requery', outcome ? outcome.kind : 'no answer');

    if (outcome && (outcome.kind === 'confirmed' || outcome.kind === 'refused')) {
      await this.apply(p.id, outcome, `re-query ${attempt}`);
      return;
    }
    const delay = this.config.retryDelaysMs[attempt];
    const base = p.sent_at ?? this.now();
    const next = delay === undefined ? null : new Date(base.getTime() + delay);
    await this.transaction((q) =>
      q.query(`UPDATE payments SET retry_count = $2, next_retry_at = $3 WHERE id = $1`,
        [p.id, attempt, next]));
    if (!next) this.logger.warn(`${reference} still Unknown after ${attempt} re-queries, waiting for reconciliation`);
  }

  async view(reference: string): Promise<PayResponse> {
    const p = await this.payments.findByReference(reference);
    if (!p) throw new NotFoundError('Payment not found');
    return {
      reference: p.reference,
      status: p.status,
      message: STATUS_MESSAGES[p.status],
      failureReason: p.failureReason,
    };
  }

  /** Full payment history for support employees (FR-20). */
  async supportView(reference: string) {
    const payment = await this.payments.findByReference(reference);
    if (!payment) throw new NotFoundError('Payment not found');
    const { rows: ids } = await this.transaction((q) =>
      q.query<{ id: string; billerCode: string; createdAt: Date; sentAt: Date | null; billerReference: string | null }>(
        `SELECT p.id, b.code AS "billerCode", p.created_at AS "createdAt",
                p.sent_at AS "sentAt", p.biller_reference AS "billerReference"
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         JOIN billers b ON b.id = s.biller_id
         WHERE p.reference = $1`,
        [reference],
      ),
    );
    const id = ids[0].id;
    const history = await this.transaction((q) =>
      q.query(
        `SELECT from_status AS "fromStatus", to_status AS "toStatus", reason, occurred_at AS "occurredAt"
         FROM payment_status_history WHERE payment_id = $1 ORDER BY occurred_at, id`,
        [id],
      ),
    );
    const interactions = await this.transaction((q) =>
      q.query(
        `SELECT interaction_type AS "interactionType", outcome, external_reference AS "externalReference",
                occurred_at AS "occurredAt"
         FROM biller_interactions WHERE payment_id = $1 ORDER BY occurred_at, id`,
        [id],
      ),
    );
    return {
      ...payment,
      billerCode: ids[0].billerCode,
      billerReference: ids[0].billerReference,
      createdAt: ids[0].createdAt,
      sentAt: ids[0].sentAt,
      history: history.rows,
      interactions: interactions.rows,
    };
  }

  /** Applies a final biller answer. Returns false if the payment was already settled. */
  private async apply(id: string, outcome: PayOutcome, source: string): Promise<boolean> {
    if (outcome.kind === 'pending') return false;
    if (outcome.kind === 'confirmed') {
      const won = await this.payments.advance(id, ['SentToBiller', 'Unknown'], 'Completed', `biller confirmed (${source})`);
      if (!won) return false;
      await this.wallets.capture(id);
      await this.transaction((q) =>
        q.query(`UPDATE payments SET biller_reference = $2, next_retry_at = NULL WHERE id = $1`,
          [id, outcome.billerReference ?? null]));
      const info = await this.loadById(id);
      await this.creditAgentCommission(info);
      await this.bus.publish({
        type: 'payment.completed',
        paymentId: id,
        reference: info.reference,
        initiatorAccountId: info.initiator_account_id,
        amount: info.amount,
        fee: info.fee,
        billerCode: info.biller_code,
        occurredAt: this.now().toISOString(),
      });
      return true;
    }
    const won = await this.payments.advance(
      id, ['SentToBiller', 'Unknown'], 'Failed', `${outcome.code}: ${outcome.reason} (${source})`);
    if (!won) return false;
    await this.transaction((q) =>
      q.query(`UPDATE payments SET failure_reason = $2, next_retry_at = NULL WHERE id = $1`,
        [id, outcome.reason]));
    await this.wallets.release(id);
    await this.payments.advance(id, ['Failed'], 'Refunded', 'hold released to the wallet');
    const info = await this.loadById(id);
    await this.bus.publish({
      type: 'payment.failed',
      paymentId: id,
      reference: info.reference,
      initiatorAccountId: info.initiator_account_id,
      amount: info.amount,
      reason: outcome.reason,
      billerCode: info.biller_code,
      occurredAt: this.now().toISOString(),
    });
    return true;
  }

  private async creditAgentCommission(p: PaymentRow): Promise<void> {
    const fee = new Decimal(p.fee);
    if (fee.lte(0)) return;
    const { rows } = await this.transaction((q) =>
      q.query<{ role: string; wallet_id: string }>(
        `SELECT a.role, w.id AS wallet_id
         FROM accounts a JOIN wallets w ON w.account_id = a.id
         WHERE a.id = $1`,
        [p.initiator_account_id],
      ),
    );
    if (!rows[0] || rows[0].role !== 'agent') return;
    const rateSetting = await this.transaction((q) =>
      q.query<{ setting_value: { rate?: string } }>(
        `SELECT setting_value FROM system_settings WHERE setting_key = 'agent_commission'`,
      ),
    );
    const rate = rateSetting.rows[0]?.setting_value?.rate ?? AGENT_COMMISSION_RATE;
    const commission = fee.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (commission.lte(0)) return;
    await this.wallets.creditCommission(p.id, rows[0].wallet_id, commission.toFixed(2), rate);
  }

  private async markUnknown(id: string, why: string): Promise<void> {
    const won = await this.payments.advance(id, ['SentToBiller'], 'Unknown', `no answer from biller: ${why}`);
    if (!won) return;
    const first = this.config.retryDelaysMs[0];
    const next = first === undefined ? null : new Date(this.now().getTime() + first);
    await this.transaction((q) =>
      q.query(`UPDATE payments SET retry_count = 0, next_retry_at = $2 WHERE id = $1`, [id, next]));
  }

  private async usableService(id: string, inputs: Record<string, unknown>): Promise<ServiceInfo> {
    const service = await this.payments.service(id);
    if (!service.active) throw new RejectedError('Biller service is disabled');
    const missing = service.requiredInputs.filter((name) => {
      const v = inputs?.[name];
      return (typeof v !== 'string' && typeof v !== 'number') || String(v).trim() === '';
    });
    if (missing.length) throw new RejectedError(`Missing required input: ${missing.join(', ')}`);
    return service;
  }

  private async load(reference: string): Promise<PaymentRow> {
    const { rows } = await this.transaction((q) =>
      q.query<PaymentRow>(
        `SELECT p.id, p.reference, p.status, p.amount::text, p.fee::text,
                p.initiator_account_id, p.service_inputs,
                p.retry_count, p.sent_at, b.code AS biller_code
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         JOIN billers b ON b.id = s.biller_id
         WHERE p.reference = $1`,
        [reference],
      ),
    );
    if (!rows[0]) throw new NotFoundError('Payment not found');
    return rows[0];
  }

  private async loadById(id: string): Promise<PaymentRow> {
    const { rows } = await this.transaction((q) =>
      q.query<PaymentRow>(
        `SELECT p.id, p.reference, p.status, p.amount::text, p.fee::text,
                p.initiator_account_id, p.service_inputs,
                p.retry_count, p.sent_at, b.code AS biller_code
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         JOIN billers b ON b.id = s.biller_id
         WHERE p.id = $1`,
        [id],
      ),
    );
    if (!rows[0]) throw new NotFoundError('Payment not found');
    return rows[0];
  }

  /** Writes a biller interaction. Returns false if this event id was already seen. */
  private async record(
    paymentId: string, type: string, outcome: string, externalRef?: string, eventId?: string,
  ): Promise<boolean> {
    const { rows } = await this.transaction((q) =>
      q.query(
        `INSERT INTO biller_interactions (payment_id, interaction_type, outcome,
           external_reference, external_event_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (external_event_id) DO NOTHING RETURNING id`,
        [paymentId, type, outcome, externalRef ?? null, eventId ?? null],
      ),
    );
    return rows.length > 0;
  }

  private describe(outcome: PayOutcome): string {
    return outcome.kind === 'refused' ? `refused: ${outcome.code}` : outcome.kind;
  }

  private billerRef(outcome: PayOutcome): string | undefined {
    return outcome.kind === 'confirmed' ? outcome.billerReference : undefined;
  }
}
