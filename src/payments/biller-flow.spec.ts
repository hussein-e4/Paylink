import { PGlite } from '@electric-sql/pglite';
import {
  BillerAdapter, BillerPayment, BillInquiry, CallbackEvent, PayOutcome, QueryOutcome,
} from '../billers/biller-adapter';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { BillerConfig, billerConfigFromEnv } from '../billers/biller.config';
import { schemaSql, seedSql } from '../testing/schema';
import { WalletService } from '../wallet/wallet.service';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';
import { RetryWorker } from './retry-worker';

class StubBiller implements BillerAdapter {
  inquireImpl: (inputs: Record<string, unknown>) => Promise<BillInquiry> = async () => ({
    amount: '350.00',
  });
  payImpl: (p: BillerPayment, signal: AbortSignal) => Promise<PayOutcome> = async () => ({
    kind: 'confirmed',
    billerReference: 'REF-1',
  });
  queryImpl: (ref: string) => Promise<QueryOutcome> = async () => ({ kind: 'not_found' });
  parseCallback?: (body: unknown) => CallbackEvent;

  constructor(readonly code: string) {}

  inquire(inputs: Record<string, unknown>) {
    return this.inquireImpl(inputs);
  }
  pay(payment: BillerPayment, signal: AbortSignal) {
    return this.payImpl(payment, signal);
  }
  query(reference: string) {
    return this.queryImpl(reference);
  }
}

describe('PaymentProcessor: timeouts, callbacks, retries (FR-8..14, hard cases 2, 3, 6)', () => {
  let db: PGlite;
  let wallets: WalletService;
  let payments: PaymentService;
  let electro: StubBiller;
  let aqua: StubBiller;
  let topup: StubBiller;
  let config: BillerConfig;
  let now: Date;
  let processor: PaymentProcessor;
  let worker: RetryWorker;
  let walletId: string;
  let accountId: string;
  let services: Record<string, string>;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    wallets = new WalletService(tx);
    now = new Date('2026-12-18T10:00:00Z');
    payments = new PaymentService(tx, wallets, () => now);
    electro = new StubBiller('ELECTROCO');
    aqua = new StubBiller('AQUACO');
    topup = new StubBiller('TOPUPNET');
    topup.parseCallback = (body) => {
      const b = body as { eventId: string; reference: string; status: 'success' | 'failed' };
      return {
        eventId: b.eventId,
        reference: b.reference,
        outcome:
          b.status === 'success'
            ? { kind: 'confirmed', billerReference: 'TU-1' }
            : { kind: 'refused', code: 'FAILED', reason: 'Barred number' },
      };
    };

    config = {
      ...billerConfigFromEnv({}),
      timeoutMs: 40,
      retryDelaysMs: [60_000, 300_000, 900_000],
      retryWorkerEnabled: false,
    };
    const factory = BillerAdapterFactory.of(config, [electro, aqua, topup]);
    processor = new PaymentProcessor(tx, payments, wallets, factory, config, () => now);
    worker = new RetryWorker(tx, processor, config, () => now);

    const rows = (
      await db.query<{ code: string; id: string }>(
        `SELECT b.code, s.id FROM biller_services s JOIN billers b ON b.id = s.biller_id`,
      )
    ).rows;
    services = Object.fromEntries(rows.map((r) => [r.code, r.id]));
  }, 30000);

  afterAll(() => db.close());

  beforeEach(async () => {
    await db.query(`UPDATE payments SET next_retry_at = NULL WHERE status = 'Unknown'`);
    now = new Date('2026-12-18T10:00:00Z');
    walletId = await wallets.createCustomer(`flow-${Math.random()}`);
    accountId = (
      await db.query<{ account_id: string }>(`SELECT account_id FROM wallets WHERE id = $1`, [walletId])
    ).rows[0].account_id;
    await wallets.topUp(walletId, '1000.00', `topup-${walletId}`);

    electro.payImpl = async () => ({ kind: 'confirmed', billerReference: 'EL-1' });
    electro.queryImpl = async () => ({ kind: 'not_found' });
    aqua.payImpl = async () => ({ kind: 'confirmed', billerReference: 'AQ-1' });
    topup.payImpl = async () => ({ kind: 'pending' });
  });

  it('Hard case 2: slow biller becomes Unknown and money stays held', async () => {
    electro.payImpl = (_p, signal) =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve({ kind: 'confirmed' }), 500);
        signal.addEventListener('abort', () => clearTimeout(t));
      });

    const res = await processor.pay(`k-${Math.random()}`, {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: services.ELECTROCO,
      serviceInputs: { meterNumber: '1001' },
      amount: '350.00',
    });

    expect(res.status).toBe('Unknown');
    expect(res.message).toContain('being processed');
    expect(await wallets.balance(walletId)).toEqual({ available: '647.50', held: '352.50' });
  });

  it('Hard case 3: AquaCo refusal marks Failed -> Refunded and releases the hold', async () => {
    aqua.payImpl = async () => ({
      kind: 'refused',
      code: 'AQUACO-51',
      reason: 'Amount is higher than the water bill',
    });

    const res = await processor.pay(`k-${Math.random()}`, {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: services.AQUACO,
      serviceInputs: { subscriberNumber: 'W-100' },
      amount: '250.00',
    });

    expect(res.status).toBe('Refunded');
    expect(res.failureReason).toBe('Amount is higher than the water bill');
    expect(await wallets.balance(walletId)).toEqual({ available: '1000.00', held: '0.00' });
  });

  it('Hard case 6: TopUpNet duplicate callback completes once and ignores the second', async () => {
    const res = await processor.pay(`k-${Math.random()}`, {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: services.TOPUPNET,
      serviceInputs: { phoneNumber: '01000000000' },
      amount: '100.00',
    });
    expect(res.status).toBe('SentToBiller');

    const first = await processor.handleCallback('TOPUPNET', {
      eventId: 'evt-1',
      reference: res.reference,
      status: 'success',
    });
    const second = await processor.handleCallback('TOPUPNET', {
      eventId: 'evt-1',
      reference: res.reference,
      status: 'success',
    });

    expect(first).toEqual({ status: 'applied' });
    expect(second).toEqual({ status: 'duplicate' });
    expect((await processor.view(res.reference)).status).toBe('Completed');
    // 100.00 + 1.50 fee = 101.50 captured
    expect(await wallets.balance(walletId)).toEqual({ available: '898.50', held: '0.00' });
  });

  it('FR-13: Unknown payment is re-queried after 1, 5 and 15 minutes, never refunded blindly', async () => {
    electro.payImpl = (_p, signal) =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve({ kind: 'confirmed' }), 500);
        signal.addEventListener('abort', () => clearTimeout(t));
      });

    const res = await processor.pay(`k-${Math.random()}`, {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: services.ELECTROCO,
      serviceInputs: { meterNumber: '1001' },
      amount: '100.00',
    });
    expect(res.status).toBe('Unknown');

    // Before 1 minute: not due yet
    expect(await worker.runDue()).toBe(0);

    // At +1 min: retry 1 (still not found)
    now = new Date(now.getTime() + 60_000);
    expect(await worker.runDue()).toBe(1);
    expect((await processor.view(res.reference)).status).toBe('Unknown');

    // Before +5 min: not due yet
    now = new Date(now.getTime() + 120_000);
    expect(await worker.runDue()).toBe(0);

    // At +5 min: retry 2 (still not found)
    now = new Date(now.getTime() + 120_000);
    expect(await worker.runDue()).toBe(1);

    // At +15 min: retry 3 -> biller confirms
    electro.queryImpl = async () => ({ kind: 'confirmed', billerReference: 'EL-LATE' });
    now = new Date(now.getTime() + 600_000);
    expect(await worker.runDue()).toBe(1);
    expect((await processor.view(res.reference)).status).toBe('Completed');
    expect(await wallets.balance(walletId)).toEqual({ available: '897.50', held: '0.00' });
  });
});
