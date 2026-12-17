import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PaymentService } from './payment.service';
import { WalletService } from '../wallet/wallet.service';

describe('PaymentService idempotency (FR-10, hard case 1)', () => {
  let db: PGlite;
  let wallets: WalletService;
  let payments: PaymentService;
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
    payments = new PaymentService((work) => db.transaction(work), wallets);
  }, 30000);

  afterAll(() => db.close());

  beforeEach(async () => {
    walletId = await wallets.createCustomer(`user-${Math.random()}`);
    const r = await db.query<{ account_id: string }>(
      `SELECT account_id FROM wallets WHERE id = $1`, [walletId]);
    accountId = r.rows[0].account_id;
    serviceId = (await db.query<{ id: string }>(`SELECT id FROM biller_services LIMIT 1`)).rows[0].id;
    await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
  });

  const request = () => ({
    initiatorAccountId: accountId,
    payerWalletId: walletId,
    billerServiceId: serviceId,
    serviceInputs: { meter: '123' },
    amount: '350.00',
  });

  it('returns the original payment when the same key is sent twice', async () => {
    const key = `key-${Math.random()}`;
    const first = await payments.initiate(key, request());
    const second = await payments.initiate(key, request());
    expect(second.reference).toBe(first.reference);
    expect(await wallets.balance(walletId)).toEqual({ available: '147.50', held: '352.50' });
  });

  it('charges once when two identical requests arrive at the same moment', async () => {
    const key = `race-${Math.random()}`;
    const results = await Promise.all([
      payments.initiate(key, request()),
      payments.initiate(key, request()),
    ]);
    expect(results[0].reference).toBe(results[1].reference);
    const { rows } = await db.query(
      `SELECT id FROM payments WHERE initiator_account_id = $1 AND idempotency_key = $2`,
      [accountId, key]);
    expect(rows).toHaveLength(1);
    expect(await wallets.balance(walletId)).toEqual({ available: '147.50', held: '352.50' });
  });

  it('rejects a reused key with a different request', async () => {
    const key = `reuse-${Math.random()}`;
    await payments.initiate(key, request());
    await expect(
      payments.initiate(key, { ...request(), amount: '10.00' }),
    ).rejects.toThrow('Idempotency key reused with a different request');
  });
});
