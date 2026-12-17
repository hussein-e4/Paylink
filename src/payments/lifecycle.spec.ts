import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PaymentService } from './payment.service';
import { WalletService } from '../wallet/wallet.service';

describe('Payment lifecycle (FR-11, FR-12)', () => {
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
    accountId = (await db.query<{ account_id: string }>(
      `SELECT account_id FROM wallets WHERE id = $1`, [walletId])).rows[0].account_id;
    serviceId = (await db.query<{ id: string }>(`SELECT id FROM biller_services LIMIT 1`)).rows[0].id;
  });

  const request = (amount = '350.00') => ({
    initiatorAccountId: accountId,
    payerWalletId: walletId,
    billerServiceId: serviceId,
    serviceInputs: { meter: '123' },
    amount,
  });

  const statusOf = async (reference: string) =>
    (await db.query<{ status: string }>(
      `SELECT status FROM payments WHERE reference = $1`, [reference])).rows[0].status;

  const historyOf = async (reference: string) =>
    (await db.query<{ from_status: string | null; to_status: string }>(
      `SELECT h.from_status, h.to_status FROM payment_status_history h
       JOIN payments p ON p.id = h.payment_id WHERE p.reference = $1
       ORDER BY h.occurred_at, h.id`, [reference])).rows;

  it('moves Initiated to FundsHeld once the money is held, and records it', async () => {
    await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
    const { reference } = await payments.initiate(`k-${Math.random()}`, request());
    expect(await statusOf(reference)).toBe('FundsHeld');
    expect(await historyOf(reference)).toEqual([
      { from_status: null, to_status: 'Initiated' },
      { from_status: 'Initiated', to_status: 'FundsHeld' },
    ]);
  });

  it('rejects the payment and holds nothing when funds are insufficient (FR-12)', async () => {
    await wallets.topUp(walletId, '100.00', `topup-${walletId}`);
    const key = `k-${Math.random()}`;
    await expect(payments.initiate(key, request())).rejects.toThrow('Insufficient funds');
    const { rows } = await db.query<{ reference: string }>(
      `SELECT reference FROM payments WHERE initiator_account_id = $1 AND idempotency_key = $2`,
      [accountId, key]);
    expect(await statusOf(rows[0].reference)).toBe('Rejected');
    expect(await wallets.balance(walletId)).toEqual({ available: '100.00', held: '0.00' });
  });

  it('refuses a transition the state machine does not allow (FR-11)', async () => {
    await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
    const { reference } = await payments.initiate(`k-${Math.random()}`, request());
    const id = (await db.query<{ id: string }>(
      `SELECT id FROM payments WHERE reference = $1`, [reference])).rows[0].id;
    await expect(payments.moveTo(id, 'Completed')).rejects.toThrow(
      'Illegal transition: FundsHeld -> Completed');
    expect(await statusOf(reference)).toBe('FundsHeld');
  });
});
