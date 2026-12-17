import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { WalletService } from './wallet.service';

describe('WalletService', () => {
  let db: PGlite;
  let wallets: WalletService;
  let walletId: string;

  const one = async (sql: string, params: unknown[] = []) =>
    (await db.query<{ id: string }>(sql, params)).rows[0].id;

  const payment = async (total: string) =>
    one(
      `INSERT INTO payments (reference, initiator_account_id, payer_wallet_id,
         biller_service_id, idempotency_key, request_fingerprint,
         service_inputs, amount, fee, total, status)
       SELECT gen_random_uuid()::text, w.account_id, w.id, s.id,
         gen_random_uuid()::text, 'f', '{}', $2, 0, $2, 'Initiated'
       FROM wallets w, biller_services s WHERE w.id = $1 RETURNING id`,
      [walletId, total],
    );

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(readFileSync('migrations/001_schema.sql', 'utf8'));
    await db.exec(`
      INSERT INTO billers (code, name) VALUES ('E', 'ElectroCo');
      INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
      SELECT id, 'E1', 'Bill', '[]', 5, 10000 FROM billers;`);
    wallets = new WalletService((work) => db.transaction(work));
  }, 30000);

  afterAll(() => db.close());

  beforeEach(async () => {
    walletId = await wallets.createCustomer(`user-${Math.random()}`);
    await wallets.topUp(walletId, '500.00', 'topup-' + walletId);
  });

  const balance = () => wallets.balance(walletId);

  it('applies a repeated top-up only once', async () => {
    await wallets.topUp(walletId, '500.00', 'topup-' + walletId);
    expect(await balance()).toEqual({ available: '500.00', held: '0.00' });
  });

  it('holds then captures', async () => {
    const id = await payment('352.50');
    await wallets.hold(id);
    expect(await balance()).toEqual({ available: '147.50', held: '352.50' });
    await wallets.capture(id);
    await wallets.capture(id);
    expect(await balance()).toEqual({ available: '147.50', held: '0.00' });
  });

  it('releases a hold once and cannot capture it afterwards', async () => {
    const id = await payment('100.00');
    await wallets.hold(id);
    await wallets.release(id);
    await wallets.release(id);
    await expect(wallets.capture(id)).rejects.toThrow('No active hold');
    expect(await balance()).toEqual({ available: '500.00', held: '0.00' });
  });

  it('lets only one of two competing payments hold the money', async () => {
    const ids = [await payment('400.00'), await payment('400.00')];
    const results = await Promise.allSettled(ids.map((id) => wallets.hold(id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await balance()).toEqual({ available: '100.00', held: '400.00' });
  });

  it('refuses to hold a payment that was already released', async () => {
    const id = await payment('100.00');
    await wallets.hold(id);
    await wallets.release(id);
    await expect(wallets.hold(id)).rejects.toThrow('Hold already resolved');
    expect(await balance()).toEqual({ available: '500.00', held: '0.00' });
  });

  it('audits every money movement', async () => {
    const { rows } = await db.query(
      `SELECT l.id FROM ledger_entries l
       LEFT JOIN audit_logs a ON a.ledger_entry_id = l.id WHERE a.id IS NULL`,
    );
    expect(rows).toHaveLength(0);
  });
});
