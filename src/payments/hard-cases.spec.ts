import { PGlite } from '@electric-sql/pglite';
import { BillerAdapter } from '../billers/biller-adapter';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { billerConfigFromEnv } from '../billers/biller.config';
import { InProcessEventBus } from '../events/event-bus';
import { NotificationSender, NotificationService } from '../notifications/notification.service';
import { schemaSql, seedSql } from '../testing/schema';
import { WalletService } from '../wallet/wallet.service';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';

describe('Hard cases 4, 5, 8, agent commission (FR-17) & dynamic settings (FR-24)', () => {
  let db: PGlite;
  let wallets: WalletService;
  let payments: PaymentService;
  let bus: InProcessEventBus;
  let now: Date;
  let smsDown: boolean;
  let notifications: NotificationService;
  let processor: PaymentProcessor;
  let electroServiceId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    wallets = new WalletService(tx);
    now = new Date('2026-12-18T12:00:00Z');
    payments = new PaymentService(tx, wallets, () => now);
    bus = new InProcessEventBus();
    smsDown = false;
    const sender: NotificationSender = {
      send: async (channel) => {
        if (channel === 'sms' && smsDown) throw new Error('SMS provider down');
      },
    };
    notifications = new NotificationService(tx, sender, bus, () => now, 15_000, false);
    notifications.registerObservers();

    const config = billerConfigFromEnv({});
    const electro: BillerAdapter = {
      code: 'ELECTROCO',
      inquire: async () => ({ amount: '350.00' }),
      pay: async () => ({ kind: 'confirmed', billerReference: 'EL-OK' }),
      query: async () => ({ kind: 'not_found' }),
    };
    const netco: BillerAdapter = {
      code: 'NETCO',
      inquire: async () => ({ amount: '150.00' }),
      pay: async () => ({ kind: 'confirmed', billerReference: 'NC-1' }),
      query: async () => ({ kind: 'not_found' }),
    };
    const factory = BillerAdapterFactory.of(config, [electro, netco]);
    processor = new PaymentProcessor(tx, payments, wallets, factory, config, () => now, bus);

    electroServiceId = (
      await db.query<{ id: string }>(
        `SELECT s.id FROM biller_services s JOIN billers b ON b.id = s.biller_id WHERE b.code = 'ELECTROCO'`,
      )
    ).rows[0].id;
  }, 30000);

  afterAll(async () => {
    notifications.onApplicationShutdown();
    await db.close();
  });

  beforeEach(() => {
    smsDown = false;
    now = new Date('2026-12-18T12:00:00Z');
  });

  it('Hard case 4: two concurrent payments when wallet covers only one leaves balance non-negative', async () => {
    const acct = await wallets.createAccount(`race-${Math.random()}`);
    await wallets.topUp(acct.walletId, '150.00', `topup-${acct.walletId}`);

    const req = {
      initiatorAccountId: acct.accountId,
      payerWalletId: acct.walletId,
      billerServiceId: electroServiceId,
      serviceInputs: { meterNumber: '1001' },
      amount: '100.00',
    };

    const settled = await Promise.allSettled([
      processor.pay(`race-a-${Math.random()}`, req),
      processor.pay(`race-b-${Math.random()}`, req),
    ]);

    const ok = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(ok[0].status === 'fulfilled' && ok[0].value.status).toBe('Completed');
    // 150.00 - (100.00 + 2.50 fee) = 47.50
    expect(await wallets.balance(acct.walletId)).toEqual({ available: '47.50', held: '0.00' });
  });

  it('Hard case 5: payment still completes when SMS provider is down, SMS retried 3 times then undelivered', async () => {
    smsDown = true;
    const acct = await wallets.createAccount(`smsdown-${Math.random()}`);
    await wallets.topUp(acct.walletId, '500.00', `topup-${acct.walletId}`);

    const res = await processor.pay(`sms-${Math.random()}`, {
      initiatorAccountId: acct.accountId,
      payerWalletId: acct.walletId,
      billerServiceId: electroServiceId,
      serviceInputs: { meterNumber: '1001' },
      amount: '100.00',
    });

    expect(res.status).toBe('Completed');
    for (let i = 0; i < 3; i++) {
      now = new Date(now.getTime() + 60_000);
      await notifications.retryDue();
    }
    const rows = await notifications.list({ paymentReference: res.reference });
    expect(rows.find((r) => r.channel === 'push')?.status).toBe('sent');
    expect(rows.find((r) => r.channel === 'sms')?.status).toBe('undelivered');
    expect(rows.find((r) => r.channel === 'sms')?.retryCount).toBe(3);
  });

  it('Hard case 8: a new biller works with only an adapter registration and catalog entry', async () => {
    const biller = await db.query<{ id: string }>(
      `INSERT INTO billers (code, name, kind) VALUES ('NETCO', 'NetCo', 'internet') RETURNING id`,
    );
    const svc = await db.query<{ id: string }>(
      `INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
       VALUES ($1, 'NETCO_DSL', 'Home Internet', '["lineNumber"]'::jsonb, 5, 10000) RETURNING id`,
      [biller.rows[0].id],
    );
    const acct = await wallets.createAccount(`netco-${Math.random()}`);
    await wallets.topUp(acct.walletId, '500.00', `topup-${acct.walletId}`);

    const res = await processor.pay(`netco-${Math.random()}`, {
      initiatorAccountId: acct.accountId,
      payerWalletId: acct.walletId,
      billerServiceId: svc.rows[0].id,
      serviceInputs: { lineNumber: '0223456789' },
      amount: '150.00',
    });

    expect(res.status).toBe('Completed');
    // Internet tiered fee <= 200 EGP is 2.00 -> 500 - 152 = 348.00
    expect(await wallets.balance(acct.walletId)).toEqual({ available: '348.00', held: '0.00' });
  });

  it('FR-17: credits 40% agent commission to the agent wallet upon payment completion', async () => {
    const agent = await wallets.createAccount(`agent-${Math.random()}`, 'agent');
    await wallets.topUp(agent.walletId, '500.00', `topup-${agent.walletId}`);

    const res = await processor.pay(`agent-${Math.random()}`, {
      initiatorAccountId: agent.accountId,
      payerWalletId: agent.walletId,
      billerServiceId: electroServiceId,
      serviceInputs: { meterNumber: '1001' },
      amount: '100.00',
    });

    expect(res.status).toBe('Completed');
    // 100 + 2.50 fee debited, 40% of 2.50 = 1.00 commission credited -> 398.50
    expect(await wallets.balance(agent.walletId)).toEqual({ available: '398.50', held: '0.00' });
  });
});
