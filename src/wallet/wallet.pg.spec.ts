import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { WalletService } from './wallet.service';

// Runs only when TEST_DATABASE_URL is set (always set in CI). Skipped on machines without PostgreSQL.
const runIfDb = process.env.TEST_DATABASE_URL ? describe : describe.skip;

const pool = new Pool({
  connectionString: process.env.TEST_DATABASE_URL,
  max: 10,
});
const wallets = new WalletService((work) =>
  pool.connect().then(async (client) => {
    try {
      await client.query('BEGIN');
      const result = await work({ query: (sql, p) => client.query(sql, p) as any });
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }),
);

const q = async <T = any>(sql: string, params: unknown[] = []) =>
  (await pool.query<T>(sql, params)).rows;

const payment = async (walletId: string, total: string) =>
  (
    await q<{ id: string }>(
      `INSERT INTO payments (reference, initiator_account_id, payer_wallet_id,
         biller_service_id, idempotency_key, request_fingerprint,
         service_inputs, amount, fee, total, status)
       SELECT gen_random_uuid()::text, w.account_id, w.id, s.id,
         gen_random_uuid()::text, 'f', '{}', $2, 0, $2, 'Initiated'
       FROM wallets w, biller_services s WHERE w.id = $1 LIMIT 1 RETURNING id`,
      [walletId, total],
    )
  )[0].id;

// WARNING: this drops the public schema. Only point TEST_DATABASE_URL at a test database.
beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await pool.query(readFileSync('migrations/001_schema.sql', 'utf8'));
  await pool.query(`INSERT INTO billers (code, name) VALUES ('E', 'ElectroCo');
    INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
    SELECT id, 'E1', 'Bill', '[]', 5, 10000 FROM billers;`);
});

afterAll(() => pool.end());

runIfDb('WalletService on real PostgreSQL', () => {
  it('lets only one of two simultaneous holds take the money (repeated 20 times)', async () => {
    for (let i = 0; i < 20; i++) {
      const walletId = await wallets.createCustomer(`pg-race-${i}-${Math.random()}`);
      await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
      const ids = [await payment(walletId, '400.00'), await payment(walletId, '400.00')];
      const results = await Promise.allSettled(ids.map((id) => wallets.hold(id)));
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await wallets.balance(walletId)).toEqual({ available: '100.00', held: '400.00' });
    }
  });

  it('never lets the same payment be held twice in parallel', async () => {
    const walletId = await wallets.createCustomer(`pg-dup-${Math.random()}`);
    await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
    const id = await payment(walletId, '100.00');
    await Promise.allSettled([wallets.hold(id), wallets.hold(id), wallets.hold(id)]);
    expect(await wallets.balance(walletId)).toEqual({ available: '400.00', held: '100.00' });
  });

  it('never goes negative with 10 parallel holds of 60 on a 500 balance', async () => {
    const walletId = await wallets.createCustomer(`pg-many-${Math.random()}`);
    await wallets.topUp(walletId, '500.00', `topup-${walletId}`);
    const ids = await Promise.all(Array.from({ length: 10 }, () => payment(walletId, '60.00')));
    await Promise.allSettled(ids.map((id) => wallets.hold(id)));
    const b = await wallets.balance(walletId);
    expect(Number(b.available)).toBeGreaterThanOrEqual(0);
    expect(Number(b.held)).toBe(480);
    expect(Number(b.available)).toBe(20);
  });
});
