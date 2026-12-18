import { DomainEvent, EventBus } from '../events/event-bus';

export interface SettlementRecord {
  referenceId: string;
  amount: string;
  status: 'settled' | 'failed';
}

export interface LedgerPaymentRecord {
  referenceId: string;
  amount: string;
  status: 'completed' | 'failed' | 'pending';
}

export type ReconciliationIssueType =
  | 'missing_in_paylink'
  | 'missing_in_settlement'
  | 'amount_mismatch'
  | 'status_mismatch';

export interface ReconciliationIssue {
  referenceId: string;
  type: ReconciliationIssueType;
  expectedAmount?: string;
  actualAmount?: string;
  expectedStatus?: string;
  actualStatus?: string;
  detectedAt: string;
}

export interface ReconciliationReport {
  batchId: string;
  matchedCount: number;
  issues: ReconciliationIssue[];
}

export interface SettlementBatchEventPayload {
  batchId: string;
  settlementRecords: SettlementRecord[];
  ledgerRecords: LedgerPaymentRecord[];
}

export class ReconciliationService {
  public readonly reconciliationIssues: ReconciliationIssue[] = [];

  registerOn(bus: EventBus): void {
    bus.subscribe<SettlementBatchEventPayload>('reconciliation.completed', (event) => {
      this.reconcileEvent(event);
    });
  }

  reconcileEvent(event: DomainEvent<SettlementBatchEventPayload>): ReconciliationReport {
    return this.reconcile(
      event.payload.batchId,
      event.payload.settlementRecords,
      event.payload.ledgerRecords,
    );
  }

  reconcile(
    batchId: string,
    settlementRecords: SettlementRecord[],
    ledgerRecords: LedgerPaymentRecord[],
  ): ReconciliationReport {
    const ledgerMap = new Map<string, LedgerPaymentRecord>();
    for (const row of ledgerRecords) {
      ledgerMap.set(row.referenceId, row);
    }

    const settlementMap = new Map<string, SettlementRecord>();
    for (const row of settlementRecords) {
      settlementMap.set(row.referenceId, row);
    }

    const issues: ReconciliationIssue[] = [];
    let matchedCount = 0;
    const now = new Date().toISOString();

    for (const s of settlementRecords) {
      const l = ledgerMap.get(s.referenceId);
      if (!l) {
        issues.push({
          referenceId: s.referenceId,
          type: 'missing_in_paylink',
          expectedAmount: s.amount,
          expectedStatus: s.status,
          detectedAt: now,
        });
        continue;
      }

      const sAmount = Number(s.amount).toFixed(2);
      const lAmount = Number(l.amount).toFixed(2);
      if (sAmount !== lAmount) {
        issues.push({
          referenceId: s.referenceId,
          type: 'amount_mismatch',
          expectedAmount: sAmount,
          actualAmount: lAmount,
          detectedAt: now,
        });
        continue;
      }

      const expectedLedgerStatus = s.status === 'settled' ? 'completed' : 'failed';
      if (l.status !== expectedLedgerStatus) {
        issues.push({
          referenceId: s.referenceId,
          type: 'status_mismatch',
          expectedStatus: expectedLedgerStatus,
          actualStatus: l.status,
          detectedAt: now,
        });
        continue;
      }

      matchedCount += 1;
    }

    for (const l of ledgerRecords) {
      if (!settlementMap.has(l.referenceId)) {
        issues.push({
          referenceId: l.referenceId,
          type: 'missing_in_settlement',
          actualAmount: Number(l.amount).toFixed(2),
          actualStatus: l.status,
          detectedAt: now,
        });
      }
    }

    this.reconciliationIssues.push(...issues);
    return { batchId, matchedCount, issues };
  }
}
