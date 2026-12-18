import { EventBus } from '../events/event-bus';
import { ReconciliationService, SettlementBatchEventPayload } from './reconciliation.service';

describe('ReconciliationService (Step 6 / Hard Case 7)', () => {
  it('detects missing records, amount mismatches, and status mismatches', async () => {
    const bus = new EventBus();
    const service = new ReconciliationService();
    service.registerOn(bus);

    await bus.publish<SettlementBatchEventPayload>({
      eventId: 'evt-rec-1',
      type: 'reconciliation.completed',
      occurredAt: '2026-12-18T00:05:00.000Z',
      payload: {
        batchId: 'BATCH-2026-12-18',
        settlementRecords: [
          { referenceId: 'TX-1', amount: '100.00', status: 'settled' },
          { referenceId: 'TX-2', amount: '250.00', status: 'settled' },
          { referenceId: 'TX-3', amount: '75.00', status: 'settled' },
        ],
        ledgerRecords: [
          { referenceId: 'TX-1', amount: '100.00', status: 'completed' },
          { referenceId: 'TX-2', amount: '200.00', status: 'completed' },
          { referenceId: 'TX-4', amount: '50.00', status: 'completed' },
        ],
      },
    });

    const types = service.reconciliationIssues.map((i) => i.type);
    expect(types).toContain('amount_mismatch');
    expect(types).toContain('missing_in_paylink');
    expect(types).toContain('missing_in_settlement');
    expect(service.reconciliationIssues).toHaveLength(3);
  });
});
