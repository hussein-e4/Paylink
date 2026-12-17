import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PaymentService } from './payment.service';
import { WalletService } from '../wallet/wallet.service';

describe('Fraud and limit checks (FR-18, FR-19)', () => {
  let db: PGlite;
  let wallets: WalletService;
  let payments: PaymentService;
  let now: Date;
  let walletId: string;
  let accountId: string;
  let serviceId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(readFileSync('migrations/001_schema.sql', 'utf8'));
    await db.exec(`
      INSERT INTO billers (code, name) VALUES ('E', 'ElectroCo');
      INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
      SELECT id, 'E1', 'Bill', '[]', 5, 10000 FROM billers;`);
    wallets = new WalletService((work) => db.transaction(work));
    payments = new PaymentService((work) => db.transaction(work), wallets, () => now);
  }, 30000);

  afterAll(() => db.close());

  beforeEach(async () => {
    now = new Date('2026-12-17T12:00:00Z');
    walletId = await wallets.createCustomer(`user-${Math.random()}`);
    accountId = (await db.query<{ account_id: string }>(
      `SELECT account_id FROM wallets WHERE id = $1`, [walletId])).rows[0].account_id;
    serviceId = (await db.query<{ id: string }>(`SELECT id FROM biller_services LIMIT 1`)).rows[0].id;
    await wallets.topUp(walletId, '30000.00', `topup-${walletId}`);
  });

  const request = (amount: string) => ({
    initiatorAccountId: accountId,
    payerWalletId: walletId,
    billerServiceId: serviceId,
    serviceInputs: { meter: '123' },
    amount,
  });

  const setVerified = () =>
    db.query(`UPDATE accounts SET verification_level = 'verified' WHERE id = $1`, [accountId]);

  it('rejects an amount above the single payment limit', async () => {
    await expect(payments.initiate(`k-${Math.random()}`, request('10000.01')))
      .rejects.toThrow('Amount above single payment limit');
  });

  it('rejects an amount below the minimum', async () => {
    await expect(payments.initiate(`k-${Math.random()}`, request('4.99')))
      .rejects.toThrow('Amount below minimum');
  });

  it('stops a basic account at the 5,000 EGP daily limit', async () => {
    await payments.initiate(`k-${Math.random()}`, request('4000.00'));
    await expect(payments.initiate(`k-${Math.random()}`, request('1500.00')))
      .rejects.toThrow('Daily limit exceeded');
  });

  it('lets a verified account go up to 30,000 EGP a day, then stops', async () => {
    await setVerified();
    await wallets.topUp(walletId, '20000.00', `topup2-${walletId}`);
    for (let i = 0; i < 7; i++) {
      // 15 seconds apart, so the velocity rule (5 per minute) does not interfere
      now = new Date(now.getTime() + 15_000);
      await payments.initiate(`k-${i}-${Math.random()}`, request('4000.00'));
    }
    now = new Date(now.getTime() + 15_000);
    await expect(payments.initiate(`k-8-${Math.random()}`, request('4000.00')))
      .rejects.toThrow('Daily limit exceeded');
  });

  it('blocks the account when more than 5 payments arrive within 60 seconds, for 10 minutes', async () => {
    for (let i = 0; i < 5; i++) {
      await payments.initiate(`burst-${i}-${Math.random()}`, request('10.00'));
    }
    await expect(payments.initiate(`burst-6-${Math.random()}`, request('10.00')))
      .rejects.toThrow('Too many payments: account blocked for 10 minutes');

    now = new Date(now.getTime() + 5 * 60 * 1000);
    await expect(payments.initiate(`later-${Math.random()}`, request('10.00')))
      .rejects.toThrow('Account is temporarily blocked');

    now = new Date(now.getTime() + 6 * 60 * 1000);
    await expect(payments.initiate(`after-${Math.random()}`, request('10.00')))
      .resolves.toBeDefined();
  });
});
