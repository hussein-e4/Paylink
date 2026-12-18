import { PGlite } from '@electric-sql/pglite';
import { InProcessEventBus } from '../events/event-bus';
import { schemaSql, seedSql } from '../testing/schema';
import { WalletService } from '../wallet/wallet.service';
import { NotificationSender, NotificationService } from './notification.service';

describe('NotificationService (Observer, FR-22, FR-23, hard case 5)', () => {
  let db: PGlite;
  let bus: InProcessEventBus;
  let wallets: WalletService;
  let sender: jest.Mocked<NotificationSender>;
  let notifications: NotificationService;
  let now: Date;
  let accountId: string;
  let walletId: string;
  let serviceId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    wallets = new WalletService(tx);
    now = new Date('2026-12-18T12:00:00Z');
    bus = new InProcessEventBus();
    sender = {
      send: jest.fn().mockResolvedValue(undefined),
    };
    notifications = new NotificationService(tx, sender, bus, () => now);
    notifications.registerObservers();

    walletId = await wallets.createCustomer(`notif-${Math.random()}`);
    accountId = (
      await db.query<{ account_id: string }>(`SELECT account_id FROM wallets WHERE id = $1`, [walletId])
    ).rows[0].account_id;
    serviceId = (await db.query<{ id: string }>(`SELECT id FROM biller_services LIMIT 1`)).rows[0].id;
  }, 30000);

  afterAll(() => db.close());

  beforeEach(() => {
    now = new Date('2026-12-18T12:00:00Z');
    sender.send.mockReset();
    sender.send.mockResolvedValue(undefined);
  });

  async function createPayment(status: 'Completed' | 'Failed') {
    const ref = `ref-${Math.random()}`;
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO payments (reference, initiator_account_id, payer_wallet_id,
         biller_service_id, idempotency_key, request_fingerprint, service_inputs,
         amount, fee, total, status)
       VALUES ($1, $2, $3, $4, $5, 'fp', '{}', 100.00, 2.50, 102.50, $6)
       RETURNING id`,
      [ref, accountId, walletId, serviceId, `key-${Math.random()}`, status],
    );
    return { id: rows[0].id, reference: ref };
  }

  it('FR-22: sends SMS and push on payment completion and failure with clear reason', async () => {
    const ok = await createPayment('Completed');
    await bus.publish({
      type: 'payment.completed',
      paymentId: ok.id,
      reference: ok.reference,
      initiatorAccountId: accountId,
      amount: '100.00',
      fee: '2.50',
      billerCode: 'ELECTROCO',
      occurredAt: now.toISOString(),
    });

    const okRows = await notifications.list({ paymentReference: ok.reference });
    expect(okRows).toHaveLength(2);
    expect(okRows.map((r) => r.channel).sort()).toEqual(['push', 'sms']);
    expect(okRows.every((r) => r.status === 'sent')).toBe(true);

    const fail = await createPayment('Failed');
    await bus.publish({
      type: 'payment.failed',
      paymentId: fail.id,
      reference: fail.reference,
      initiatorAccountId: accountId,
      amount: '250.00',
      reason: 'Amount is higher than the water bill',
      billerCode: 'AQUACO',
      occurredAt: now.toISOString(),
    });

    const failRows = await notifications.list({ paymentReference: fail.reference });
    expect(failRows).toHaveLength(2);
    const sms = failRows.find((r) => r.channel === 'sms')!;
    expect(sms.message).toContain('Amount is higher than the water bill');
  });

  it('Hard case 5 / FR-23: retries failed SMS 3 times then marks undelivered without failing payment', async () => {
    sender.send.mockImplementation(async (channel) => {
      if (channel === 'sms') throw new Error('SMS gateway timeout');
    });

    const p = await createPayment('Completed');
    await expect(
      bus.publish({
        type: 'payment.completed',
        paymentId: p.id,
        reference: p.reference,
        initiatorAccountId: accountId,
        amount: '100.00',
        fee: '2.50',
        billerCode: 'ELECTROCO',
        occurredAt: now.toISOString(),
      }),
    ).resolves.toBeUndefined();

    // Push succeeded immediately; SMS entered retrying (retry_count = 0)
    let rows = await notifications.list({ paymentReference: p.reference });
    expect(rows.find((r) => r.channel === 'push')?.status).toBe('sent');
    let sms = rows.find((r) => r.channel === 'sms')!;
    expect(sms.status).toBe('retrying');
    expect(sms.retryCount).toBe(0);

    // Retry 1, Retry 2, Retry 3 -> after 3rd retry failure, marked undelivered
    for (let attempt = 1; attempt <= 3; attempt++) {
      now = new Date(now.getTime() + 60_000);
      await notifications.retryDue();
      rows = await notifications.list({ paymentReference: p.reference });
      sms = rows.find((r) => r.channel === 'sms')!;
      expect(sms.retryCount).toBe(attempt);
      expect(sms.status).toBe(attempt < 3 ? 'retrying' : 'undelivered');
    }

    // No more retries once undelivered
    now = new Date(now.getTime() + 60_000);
    expect(await notifications.retryDue()).toBe(0);
  });
});
