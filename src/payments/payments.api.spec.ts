import { readFileSync } from 'node:fs';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';
import { WalletService } from '../wallet/wallet.service';

describe('Payments HTTP API (4d)', () => {
  let db: PGlite;
  let app: INestApplication;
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
    const wallets = new WalletService((work) => db.transaction(work));
    const payments = new PaymentService((work) => db.transaction(work), wallets);

    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [{ provide: PaymentService, useValue: payments }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    walletId = await wallets.createCustomer(`api-${Math.random()}`);
    accountId = (await db.query<{ account_id: string }>(
      `SELECT account_id FROM wallets WHERE id = $1`, [walletId])).rows[0].account_id;
    serviceId = (await db.query<{ id: string }>(`SELECT id FROM biller_services LIMIT 1`)).rows[0].id;
    await wallets.topUp(walletId, '5000.00', `topup-${walletId}`);
  }, 30000);

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  const body = () => ({
    initiatorAccountId: accountId,
    payerWalletId: walletId,
    billerServiceId: serviceId,
    serviceInputs: { meter: '123' },
    amount: '350.00',
  });

  it('POST /payments without an Idempotency-Key header is rejected with 400', async () => {
    await request(app.getHttpServer()).post('/payments').send(body()).expect(400);
  });

  it('POST /payments twice with the same key returns the same payment', async () => {
    const key = `api-${Math.random()}`;
    const first = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', key).send(body()).expect(201);
    const second = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', key).send(body()).expect(201);
    expect(second.body.reference).toBe(first.body.reference);
    expect(first.body.status).toBe('FundsHeld');
  });

  it('GET /payments/:reference returns the payment and its status', async () => {
    const key = `get-${Math.random()}`;
    const created = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', key).send(body()).expect(201);
    const res = await request(app.getHttpServer())
      .get(`/payments/${created.body.reference}`).expect(200);
    expect(res.body).toMatchObject({ reference: created.body.reference, status: 'FundsHeld' });
  });

  it('serves an OpenAPI document that lists the payment endpoints', async () => {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('PayLink').build());
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(['/payments', '/payments/{reference}']));
  });
});
