import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { AppModule } from './app.module';
import { setupSwagger } from './swagger';
import { schemaSql, seedSql } from './testing/schema';

const url = process.env.TEST_DATABASE_URL;

// Uses its own database, because the wallet tests reset the shared one.
(url ? describe : describe.skip)('running application', () => {
  let app: INestApplication;
  let db: Client;
  let mockBiller: Server;
  let ids: { account: string; wallet: string; service: string };

  beforeAll(async () => {
    mockBiller = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url?.startsWith('/v2/accounts/')) {
        res.end(JSON.stringify({ meterId: '1001', duePiasters: 10000, subscriberFullName: 'Test' }));
        return;
      }
      res.end(JSON.stringify({ paymentState: 'SETTLED', confirmationCode: 'EL2-TEST' }));
    });
    await new Promise<void>((resolve) => mockBiller.listen(0, '127.0.0.1', resolve));
    process.env.ELECTROCO_URL = `http://127.0.0.1:${(mockBiller.address() as AddressInfo).port}`;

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
    await db.query(schemaSql());
    await db.query(seedSql());
    await db.query(`
      WITH a AS (INSERT INTO accounts (login_identifier, role, verification_level)
        VALUES ('wiring', 'customer', 'basic') RETURNING id),
      w AS (INSERT INTO wallets (account_id) SELECT id FROM a RETURNING id)
      INSERT INTO ledger_entries (wallet_id, movement_type, available_delta, held_delta, movement_key)
      SELECT id, 'topup', 500, 0, 'seed' FROM w;`);
    ids = (
      await db.query(
        `SELECT w.account_id AS account, w.id AS wallet, s.id AS service
         FROM wallets w, biller_services s
         JOIN billers b ON b.id = s.biller_id
         WHERE b.code = 'ELECTROCO'`,
      )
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
    await new Promise<void>((resolve) => mockBiller?.close(() => resolve()));
  });

  it('answers GET /health', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('serves the OpenAPI document', async () => {
    const res = await request(app.getHttpServer()).get('/api-json').expect(200);
    expect(Object.keys(res.body.paths)).toContain('/payments');
  });

  it('pays a bill through HTTP and returns 400 (not 500) on invalid requests', async () => {
    const res = await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', 'wiring-1')
      .send({
        initiatorAccountId: ids.account,
        payerWalletId: ids.wallet,
        billerServiceId: ids.service,
        serviceInputs: { meterNumber: '1001' },
        amount: '100.00',
      })
      .expect(201);
    expect(res.body.status).toBe('Completed');

    await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', 'wiring-bad')
      .send({
        initiatorAccountId: ids.account,
        payerWalletId: ids.wallet,
        billerServiceId: ids.service,
        serviceInputs: { meterNumber: '1001' },
        amount: 'bad',
      })
      .expect(400);
  });
});
