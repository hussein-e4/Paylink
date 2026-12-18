import { OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { NotFoundError, RejectedError } from '../common/errors';
import { EventBus } from '../events/event-bus';
import { PaymentState } from '../payments/payment-state';
import { PaymentService } from '../payments/payment.service';
import { Transaction, WalletService } from '../wallet/wallet.service';

export interface SettlementRecordInput {
  paymentReference: string;
  amount: string;
  outcome: 'paid' | 'failed';
}

export interface ReconcileInput {
  billerCode: string;
  fileReference: string;
  settlementDate: string; // YYYY-MM-DD
  records?: SettlementRecordInput[];
  /** Optional CSV lines: paymentReference,amount,outcome */
  csv?: string;
}

export interface ReconciliationIssueView {
  id: string;
  paymentReference: string | null;
  reason: string;
  status: string;
  detectedAt: Date;
}

export interface ReconciliationReport {
  settlementFileId: string;
  billerCode: string;
  fileReference: string;
  settlementDate: string;
  recordCount: number;
  issues: ReconciliationIssueView[];
}

/**
 * Compares biller settlement files against PayLink's payments, settles any
 * remaining Unknown payments (section 2.5), and flags differences (FR-26, hard case 7).
 */
export class ReconciliationService implements OnModuleInit, OnApplicationShutdown {
  private unsubscribers: Array<() => void> = [];

  constructor(
    private readonly transaction: Transaction,
    private readonly payments: PaymentService,
    private readonly wallets: WalletService,
    private readonly bus: EventBus,
  ) {}

  onModuleInit() {
    this.registerObservers();
  }

  onApplicationShutdown() {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  registerObservers(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers.push(
      this.bus.subscribe('settlement.uploaded', (e) =>
        this.reconcileFile(e.settlementFileId).then(() => undefined),
      ),
    );
  }

  /** Ingests a settlement file, emits settlement.uploaded, and returns the report. */
  async reconcile(input: ReconcileInput): Promise<ReconciliationReport> {
    const records = this.parseRecords(input);
    const fileId = await this.ingest(input, records);
    await this.bus.publish({
      type: 'settlement.uploaded',
      settlementFileId: fileId,
      billerCode: input.billerCode.toUpperCase(),
      fileReference: input.fileReference,
      occurredAt: new Date().toISOString(),
    });
    return this.reconcileFile(fileId);
  }

  /** Idempotently reconciles an ingested settlement file and returns its report. */
  async reconcileFile(settlementFileId: string): Promise<ReconciliationReport> {
    const file = await this.loadFile(settlementFileId);
    if (!file.processed_at) {
      await this.processFile(file);
    }
    return this.report(settlementFileId);
  }

  async listFiles() {
    const { rows } = await this.transaction((q) =>
      q.query<{
        id: string;
        billerCode: string;
        fileReference: string;
        settlementDate: string;
        receivedAt: Date;
        processedAt: Date | null;
        issueCount: number;
      }>(
        `SELECT f.id, b.code AS "billerCode", f.file_reference AS "fileReference",
                f.settlement_date::text AS "settlementDate", f.received_at AS "receivedAt",
                f.processed_at AS "processedAt",
                (SELECT count(*)::int FROM reconciliation_issues i WHERE i.settlement_file_id = f.id) AS "issueCount"
         FROM settlement_files f
         JOIN billers b ON b.id = f.biller_id
         ORDER BY f.received_at DESC`,
      ),
    );
    return rows;
  }

  async report(settlementFileId: string): Promise<ReconciliationReport> {
    const file = await this.loadFile(settlementFileId);
    const { rows: issues } = await this.transaction((q) =>
      q.query<ReconciliationIssueView>(
        `SELECT i.id,
                COALESCE(p.reference, r.payment_reference) AS "paymentReference",
                i.reason, i.status, i.detected_at AS "detectedAt"
         FROM reconciliation_issues i
         LEFT JOIN payments p ON p.id = i.payment_id
         LEFT JOIN settlement_records r ON r.id = i.settlement_record_id
         WHERE i.settlement_file_id = $1
         ORDER BY i.detected_at, i.id`,
        [settlementFileId],
      ),
    );
    return {
      settlementFileId,
      billerCode: file.biller_code,
      fileReference: file.file_reference,
      settlementDate: file.settlement_date,
      recordCount: file.record_count,
      issues,
    };
  }

  async resolveIssue(issueId: string): Promise<{ id: string; status: string }> {
    const { rows } = await this.transaction((q) =>
      q.query<{ id: string; status: string }>(
        `UPDATE reconciliation_issues SET status = 'resolved' WHERE id = $1 RETURNING id, status`,
        [issueId],
      ),
    );
    if (!rows[0]) throw new NotFoundError('Reconciliation issue not found');
    return rows[0];
  }

  private parseRecords(input: ReconcileInput): SettlementRecordInput[] {
    if (Array.isArray(input.records)) return input.records;
    if (typeof input.csv === 'string') {
      return input.csv
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.toLowerCase().startsWith('paymentreference,'))
        .map((line) => {
          const [paymentReference, amount, outcome] = line.split(',').map((s) => s.trim());
          if (!paymentReference || !amount || (outcome !== 'paid' && outcome !== 'failed')) {
            throw new RejectedError(`Invalid CSV settlement row: ${line}`);
          }
          return { paymentReference, amount, outcome };
        });
    }
    throw new RejectedError('Either records or csv must be provided');
  }

  private async ingest(input: ReconcileInput, records: SettlementRecordInput[]): Promise<string> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.settlementDate)) {
      throw new RejectedError('settlementDate must be YYYY-MM-DD');
    }
    const code = input.billerCode.toUpperCase();
    return this.transaction(async (q) => {
      const biller = await q.query<{ id: string }>(`SELECT id FROM billers WHERE code = $1`, [code]);
      if (!biller.rows[0]) throw new NotFoundError(`Unknown biller ${code}`);
      const billerId = biller.rows[0].id;

      const existing = await q.query<{ id: string }>(
        `SELECT id FROM settlement_files WHERE biller_id = $1 AND file_reference = $2`,
        [billerId, input.fileReference],
      );
      if (existing.rows[0]) return existing.rows[0].id;

      const inserted = await q.query<{ id: string }>(
        `INSERT INTO settlement_files (biller_id, file_reference, settlement_date)
         VALUES ($1, $2, $3::date) RETURNING id`,
        [billerId, input.fileReference, input.settlementDate],
      );
      const fileId = inserted.rows[0].id;

      for (const r of records) {
        await q.query(
          `INSERT INTO settlement_records (settlement_file_id, payment_reference, amount, reported_outcome)
           VALUES ($1, $2, $3, $4)`,
          [fileId, r.paymentReference, r.amount, r.outcome],
        );
      }
      return fileId;
    });
  }

  private async processFile(file: FileRow): Promise<void> {
    const records = await this.transaction((q) =>
      q.query<{
        id: string;
        payment_reference: string;
        amount: string;
        reported_outcome: 'paid' | 'failed';
      }>(
        `SELECT id, payment_reference, amount::text, reported_outcome
         FROM settlement_records WHERE settlement_file_id = $1`,
        [file.id],
      ),
    );

    const seenPaymentIds = new Set<string>();
    const toEmit: Array<
      | { kind: 'completed'; id: string; reference: string; accountId: string; amount: string; fee: string }
      | { kind: 'failed'; id: string; reference: string; accountId: string; amount: string; reason: string }
    > = [];

    for (const rec of records.rows) {
      const payment = await this.findPaymentForBiller(rec.payment_reference, file.biller_id);
      if (!payment) {
        await this.flagIssue(file.id, null, rec.id, 'missing_in_paylink: payment reference not found');
        continue;
      }
      seenPaymentIds.add(payment.id);
      await this.transaction((q) =>
        q.query(`UPDATE settlement_records SET matched_payment_id = $2 WHERE id = $1`, [rec.id, payment.id]),
      );

      if (!new Decimal(rec.amount).eq(payment.amount)) {
        await this.flagIssue(
          file.id,
          payment.id,
          rec.id,
          `amount_mismatch: PayLink has ${payment.amount}, settlement has ${rec.amount}`,
        );
        continue;
      }

      if (payment.status === 'Unknown') {
        if (rec.reported_outcome === 'paid') {
          const won = await this.payments.advance(
            payment.id,
            ['Unknown'],
            'Completed',
            'confirmed by settlement file',
          );
          if (won) {
            await this.wallets.capture(payment.id);
            toEmit.push({
              kind: 'completed',
              id: payment.id,
              reference: payment.reference,
              accountId: payment.initiator_account_id,
              amount: payment.amount,
              fee: payment.fee,
            });
          }
        } else {
          const won = await this.payments.advance(
            payment.id,
            ['Unknown'],
            'Failed',
            'refused in settlement file',
          );
          if (won) {
            await this.wallets.release(payment.id);
            await this.payments.advance(payment.id, ['Failed'], 'Refunded', 'hold released after settlement');
            toEmit.push({
              kind: 'failed',
              id: payment.id,
              reference: payment.reference,
              accountId: payment.initiator_account_id,
              amount: payment.amount,
              reason: 'Biller settlement reported failure',
            });
          }
        }
        continue;
      }

      if (
        (payment.status === 'Failed' || payment.status === 'Refunded' || payment.status === 'Rejected') &&
        rec.reported_outcome === 'paid'
      ) {
        await this.flagIssue(
          file.id,
          payment.id,
          rec.id,
          `status_mismatch: PayLink has ${payment.status}, settlement lists paid`,
        );
      } else if (payment.status === 'Completed' && rec.reported_outcome === 'failed') {
        await this.flagIssue(
          file.id,
          payment.id,
          rec.id,
          'status_mismatch: PayLink has Completed, settlement lists failed',
        );
      }
    }

    // Check PayLink payments for this biller on settlement_date missing from settlement file
    const locals = await this.transaction((q) =>
      q.query<MatchedPayment>(
        `SELECT p.id, p.reference, p.status, p.amount::text, p.fee::text, p.initiator_account_id
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         WHERE s.biller_id = $1
           AND (p.created_at AT TIME ZONE 'UTC')::date = $2::date
           AND p.status IN ('Completed', 'Unknown')`,
        [file.biller_id, file.settlement_date],
      ),
    );
    for (const p of locals.rows) {
      if (seenPaymentIds.has(p.id)) continue;
      if (p.status === 'Completed') {
        await this.flagIssue(file.id, p.id, null, 'missing_in_settlement: Completed in PayLink but absent from settlement file');
      } else if (p.status === 'Unknown') {
        const won = await this.payments.advance(
          p.id,
          ['Unknown'],
          'Failed',
          'reconciliation found no payment in settlement file',
        );
        if (won) {
          await this.wallets.release(p.id);
          await this.payments.advance(p.id, ['Failed'], 'Refunded', 'hold released after reconciliation');
          toEmit.push({
            kind: 'failed',
            id: p.id,
            reference: p.reference,
            accountId: p.initiator_account_id,
            amount: p.amount,
            reason: 'Biller did not receive the payment',
          });
        }
      }
    }

    await this.transaction((q) =>
      q.query(`UPDATE settlement_files SET processed_at = now() WHERE id = $1`, [file.id]),
    );

    for (const ev of toEmit) {
      if (ev.kind === 'completed') {
        await this.bus.publish({
          type: 'payment.completed',
          paymentId: ev.id,
          reference: ev.reference,
          initiatorAccountId: ev.accountId,
          amount: ev.amount,
          fee: ev.fee,
          billerCode: file.biller_code,
          occurredAt: new Date().toISOString(),
        });
      } else {
        await this.bus.publish({
          type: 'payment.failed',
          paymentId: ev.id,
          reference: ev.reference,
          initiatorAccountId: ev.accountId,
          amount: ev.amount,
          reason: ev.reason,
          billerCode: file.biller_code,
          occurredAt: new Date().toISOString(),
        });
      }
    }
  }

  private async findPaymentForBiller(reference: string, billerId: string): Promise<MatchedPayment | null> {
    const { rows } = await this.transaction((q) =>
      q.query<MatchedPayment>(
        `SELECT p.id, p.reference, p.status, p.amount::text, p.fee::text, p.initiator_account_id
         FROM payments p
         JOIN biller_services s ON s.id = p.biller_service_id
         WHERE p.reference = $1 AND s.biller_id = $2`,
        [reference, billerId],
      ),
    );
    return rows[0] ?? null;
  }

  private async flagIssue(
    fileId: string,
    paymentId: string | null,
    recordId: string | null,
    reason: string,
  ): Promise<void> {
    await this.transaction((q) =>
      q.query(
        `INSERT INTO reconciliation_issues (settlement_file_id, payment_id, settlement_record_id, reason)
         VALUES ($1, $2, $3, $4)`,
        [fileId, paymentId, recordId, reason],
      ),
    );
  }

  private async loadFile(id: string): Promise<FileRow> {
    const { rows } = await this.transaction((q) =>
      q.query<FileRow>(
        `SELECT f.id, f.biller_id, b.code AS biller_code, f.file_reference,
                f.settlement_date::text, f.processed_at,
                (SELECT count(*)::int FROM settlement_records r WHERE r.settlement_file_id = f.id) AS record_count
         FROM settlement_files f
         JOIN billers b ON b.id = f.biller_id
         WHERE f.id = $1`,
        [id],
      ),
    );
    if (!rows[0]) throw new NotFoundError('Settlement file not found');
    return rows[0];
  }
}

interface FileRow {
  id: string;
  biller_id: string;
  biller_code: string;
  file_reference: string;
  settlement_date: string;
  processed_at: Date | null;
  record_count: number;
}

interface MatchedPayment {
  id: string;
  reference: string;
  status: PaymentState;
  amount: string;
  fee: string;
  initiator_account_id: string;
}
