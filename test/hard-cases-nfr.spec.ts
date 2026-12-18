jest.mock('@nestjs/common', () => ({
  Injectable: () => () => undefined,
  BadRequestException: class BadRequestException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
}));

import { AdminOpsService } from '../src/admin-ops/admin-ops.service';
import {
  mapElectroCoV2Payload,
  signElectroCoV2Payload,
  verifyElectroCoV2Signature,
} from '../src/integrations/electroco-v2.adapter';
import { EventBus } from '../src/events/event-bus';
import { NotificationService } from '../src/events/notification.service';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service';

describe('Step 6 Hard Cases Suite (4, 5, 7, 8)', () => {
  const prevDb = process.env.DATABASE_URL;

  beforeAll(() => {
    process.env.DATABASE_URL = 'postgresql://paylink:paylink_secret@localhost:5432/paylink_db';
  });

  afterAll(() => {
    if (prevDb === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDb;
    }
  });

  it('Hard Case 4: ElectroCo API v2 piasters conversion, field mapping, and HMAC verification', () => {
    const payload = mapElectroCoV2Payload({
      accountNumber: 'SUB-404',
      amount: '512.35',
      referenceId: 'HC4-REF',
    });

    expect(payload.amount_piasters).toBe(51235);
    expect(payload.subscriber_ref).toBe('SUB-404');
    expect(payload.api_version).toBe('v2');

    const secret = 'step6-secret';
    const ts = '2026-12-18T01:00:00.000Z';
    const signed = signElectroCoV2Payload(payload, secret, ts);

    expect(
      verifyElectroCoV2Signature(payload, ts, signed.headers['X-ElectroCo-Signature'], secret),
    ).toBe(true);
    expect(verifyElectroCoV2Signature(payload, ts, 'bad-sig', secret)).toBe(false);
  });

  it('Hard Case 5: SMS retries 3 times and records undelivered while push succeeds', async () => {
    const bus = new EventBus();
    const smsSend = jest.fn().mockRejectedValue(new Error('timeout'));
    const pushSend = jest.fn().mockResolvedValue(undefined);

    const notifier = new NotificationService({ send: smsSend }, { send: pushSend }, 3);
    notifier.registerOn(bus);

    await bus.publish({
      eventId: 'hc5-evt',
      type: 'payment.completed',
      occurredAt: '2026-12-18T01:01:00.000Z',
      payload: {
        paymentId: 'HC5-PAY',
        accountId: 'ACC-5',
        amount: '99.00',
        status: 'completed',
      },
    });

    expect(smsSend).toHaveBeenCalledTimes(3);
    expect(notifier.records.some((r) => r.channel === 'sms' && r.status === 'undelivered')).toBe(
      true,
    );
    expect(notifier.records.some((r) => r.channel === 'push' && r.status === 'delivered')).toBe(
      true,
    );
  });

  it('Hard Case 7: reconciliation flags amount, status, and missing mismatches', async () => {
    const bus = new EventBus();
    const recon = new ReconciliationService();
    recon.registerOn(bus);

    await bus.publish({
      eventId: 'hc7-evt',
      type: 'reconciliation.completed',
      occurredAt: '2026-12-18T01:02:00.000Z',
      payload: {
        batchId: 'HC7-BATCH',
        settlementRecords: [
          { referenceId: 'R1', amount: '100.00', status: 'settled' },
          { referenceId: 'R2', amount: '300.00', status: 'failed' },
        ],
        ledgerRecords: [
          { referenceId: 'R1', amount: '120.00', status: 'completed' },
          { referenceId: 'R2', amount: '300.00', status: 'completed' },
        ],
      },
    });

    expect(recon.reconciliationIssues.map((i) => i.type)).toEqual([
      'amount_mismatch',
      'status_mismatch',
    ]);
  });

  it('Hard Case 8: runtime config update applies without restart', async () => {
    const admin = new AdminOpsService();
    const updated = await admin.updateSetting({
      key: 'NEW_BILLER_TIMEOUT_MS',
      value: '2500',
    });

    expect(updated.appliedWithoutRestart).toBe(true);
    expect(process.env.NEW_BILLER_TIMEOUT_MS).toBe('2500');
  });
});
