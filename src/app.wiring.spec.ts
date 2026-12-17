import { readFileSync } from 'node:fs';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger';

const url = process.env.TEST_DATABASE_URL;

// Uses its own database, because the wallet tests reset the shared one.
(url ? describe : describe.skip)('running application', () => {
  let app: INestApplication;
  let db: Client;
  let ids: { account: string; wallet: string; service: string };

  beforeAll(async () => {
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query('DROP DATABASE IF EXISTS paylink_app_test WITH (FORCE)');
    await admin.query('CREATE DATABASE paylink_app_test');
    await admin.end();

    const appUrl = new URL(url!);
    appUrl.pathname = '/paylink_app_test';
    process.env.DATABASE_URL = appUrl.toString();

    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query(readFileSync('migrations/001_schema.sql', 'utf8'));
    await db.query(`
      INSERT INTO billers (code, name) VALUES ('E', 'ElectroCo');
      INSERT INTO biller_services (biller_id, code, name, required_inputs, min_amount, max_amount)
      SELECT id, 'E1', 'Bill', '[]', 5, 10000 FROM billers;
      WITH a AS (INSERT INTO accounts (login_identifier, role, verification_level)
        VALUES ('wiring', 'customer', 'basic') RETURNING id),
      w AS (INSERT INTO wallets (account_id) SELECT id FROM a RETURNING id)
      INSERT INTO ledger_entries (wallet_id, movement_type, available_delta, held_delta, movement_key)
      SELECT id, 'topup', 500, 0, 'seed' FROM w;`);
    ids = (
      await db.query(`SELECT w.account_id AS account, w.id AS wallet, s.id AS service
        FROM wallets w, biller_services s`)
    ).rows[0] as typeof ids;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupSwagger(app);
    await app.init();
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  it('serves the OpenAPI document', async () => {
    const res = await request(app.getHttpServer()).get('/api-json').expect(200);
    expect(Object.keys(res.body.paths)).toContain('/payments');
  });

  it('pays a bill through HTTP', async () => {
    const res = await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', 'wiring-1')
      .send({
        initiatorAccountId: ids.account,
        payerWalletId: ids.wallet,
        billerServiceId: ids.service,
        serviceInputs: { meter: '1' },
        amount: '100.00',
      })
      .expect(201);
    expect(res.body.status).toBe('FundsHeld');
  });
});
