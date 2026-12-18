import { PGlite } from '@electric-sql/pglite';
import { InProcessEventBus } from '../events/event-bus';
import { PaymentService } from '../payments/payment.service';
import { schemaSql, seedSql } from '../testing/schema';
import { WalletService } from '../wallet/wallet.service';
import { ReconciliationService } from './reconciliation.service';

describe('ReconciliationService (FR-26, hard case 7)', () => {
  let db: PGlite;
  let wallets: WalletService;
  let payments: PaymentService;
  let bus: InProcessEventBus;
  let reconciliation: ReconciliationService;
  let walletId: string;
  let accountId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    wallets = new WalletService(tx);
    payments = new PaymentService(tx, wallets);
    bus = new InProcessEventBus();
    reconciliation = new ReconciliationService(tx, payments, wallets, bus);

    walletId = await wallets.createCustomer(`recon-${Math.random()}`);
    accountId = (
      await db.query<{ account_id: string }>(`SELECT account_id FROM wallets WHERE id = $1`, [walletId])
    ).rows[0].account_id;
    await wallets.topUp(walletId, '5000.00', `topup-${walletId}`);
  }, 30000);

  afterAll(() => db.close());

  async function seedPayment(status: 'Completed' | 'Failed' | 'Unknown', amount = '100.00', billerCode = 'ELECTROCO') {
    const svc = (
      await db.query<{ id: string }>(
        `SELECT s.id FROM biller_services s JOIN billers b ON b.id = s.biller_id WHERE b.code = $1`,
        [billerCode],
      )
    ).rows[0].id;
    const res = await payments.initiate(`k-${Math.random()}`, {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: svc,
      serviceInputs: { meterNumber: '1001', subscriberNumber: 'W-100' },
      amount,
    });
    const row = (await db.query<{ id: string }>(`SELECT id FROM payments WHERE reference = $1`, [res.reference])).rows[0];
    await payments.moveTo(row.id, 'SentToBiller');
    if (status === 'Completed') {
      await payments.moveTo(row.id, 'Completed');
      await wallets.capture(row.id);
    } else if (status === 'Failed') {
      await payments.moveTo(row.id, 'Failed');
      await wallets.release(row.id);
    } else {
      await payments.moveTo(row.id, 'Unknown');
    }
    return res.reference;
  }

  it('Hard case 7: flags a settlement record that lists a payment PayLink has as Failed', async () => {
    const failedRef = await seedPayment('Failed', '200.00');
    const okRef = await seedPayment('Completed', '150.00');

    const report = await reconciliation.reconcile({
      billerCode: 'ELECTROCO',
      fileReference: `settle-${Math.random()}`,
      settlementDate: new Date().toISOString().slice(0, 10),
      records: [
        { paymentReference: okRef, amount: '150.00', outcome: 'paid' },
        { paymentReference: failedRef, amount: '200.00', outcome: 'paid' },
      ],
    });

    expect(report.issues).toHaveLength(1);
    expect(report.issues[0].paymentReference).toBe(failedRef);
    expect(report.issues[0].reason).toContain('Failed');
    expect(report.issues[0].status).toBe('open');
  });

  it('settles Unknown payments confirmed or absent in the settlement file and flags amount mismatches', async () => {
    const unknownPaidRef = await seedPayment('Unknown', '300.00', 'AQUACO');
    const unknownMissingRef = await seedPayment('Unknown', '120.00', 'AQUACO');
    const completedMismatchRef = await seedPayment('Completed', '100.00', 'AQUACO');

    const report = await reconciliation.reconcile({
      billerCode: 'AQUACO',
      fileReference: `settle-${Math.random()}`,
      settlementDate: new Date().toISOString().slice(0, 10),
      records: [
        { paymentReference: unknownPaidRef, amount: '300.00', outcome: 'paid' },
        { paymentReference: completedMismatchRef, amount: '105.00', outcome: 'paid' },
        { paymentReference: 'unknown-external-ref', amount: '50.00', outcome: 'paid' },
      ],
    });

    expect((await payments.findByReference(unknownPaidRef))?.status).toBe('Completed');
    expect((await payments.findByReference(unknownMissingRef))?.status).toBe('Refunded');

    const reasons = report.issues.map((i) => i.reason);
    expect(reasons.some((r) => r.includes('amount_mismatch'))).toBe(true);
    expect(reasons.some((r) => r.includes('missing_in_paylink'))).toBe(true);
  });
});
