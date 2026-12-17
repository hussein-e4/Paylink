import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { BillerAdapter } from '../billers/biller-adapter';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { billerConfigFromEnv } from '../billers/biller.config';
import { BillersController } from '../billers/billers.controller';
import { ApiExceptionFilter } from '../common/api-exception.filter';
import { schemaSql, seedSql } from '../testing/schema';
import { WalletService } from '../wallet/wallet.service';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';

describe('Payments & Billers HTTP API', () => {
  let db: PGlite;
  let app: INestApplication;
  let walletId: string;
  let accountId: string;
  let electroServiceId: string;
  let topupServiceId: string;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    const wallets = new WalletService(tx);
    const payments = new PaymentService(tx, wallets);
    const config = billerConfigFromEnv({});
    const electro: BillerAdapter = {
      code: 'ELECTROCO',
      inquire: async () => ({ amount: '350.00', customerName: 'Sara' }),
      pay: async () => ({ kind: 'confirmed', billerReference: 'EL-1' }),
      query: async () => ({ kind: 'not_found' }),
    };
    const topup: BillerAdapter = {
      code: 'TOPUPNET',
      inquire: async () => ({ amount: null }),
      pay: async () => ({ kind: 'pending' }),
      query: async () => ({ kind: 'pending' }),
      parseCallback: (body) => {
        const b = body as { eventId: string; reference: string; status: string };
        return {
          eventId: b.eventId,
          reference: b.reference,
          outcome:
            b.status === 'success'
              ? { kind: 'confirmed', billerReference: 'TU-1' }
              : { kind: 'refused', code: 'FAIL', reason: 'Failed' },
        };
      },
    };
    const processor = new PaymentProcessor(
      tx,
      payments,
      wallets,
      BillerAdapterFactory.of(config, [electro, topup]),
      config,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [PaymentsController, BillersController],
      providers: [
        { provide: PaymentProcessor, useValue: processor },
        { provide: 'PG_TRANSACTION', useValue: tx },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter()));
    await app.init();

    walletId = await wallets.createCustomer(`api-${Math.random()}`);
    accountId = (
      await db.query<{ account_id: string }>(`SELECT account_id FROM wallets WHERE id = $1`, [walletId])
    ).rows[0].account_id;
    const svc = await db.query<{ code: string; id: string }>(
      `SELECT b.code, s.id FROM biller_services s JOIN billers b ON b.id = s.biller_id`,
    );
    electroServiceId = svc.rows.find((r) => r.code === 'ELECTROCO')!.id;
    topupServiceId = svc.rows.find((r) => r.code === 'TOPUPNET')!.id;
    await wallets.topUp(walletId, '5000.00', `topup-${walletId}`);
  }, 30000);

  afterAll(async () => {
    await app.close();
    await db.close();
  });

  const body = () => ({
    initiatorAccountId: accountId,
    payerWalletId: walletId,
    billerServiceId: electroServiceId,
    serviceInputs: { meterNumber: '1001' },
    amount: '350.00',
  });

  it('POST /payments without an Idempotency-Key header is rejected with 400', async () => {
    await request(app.getHttpServer()).post('/payments').send(body()).expect(400);
  });

  it('returns 4xx instead of 500 for invalid inputs, insufficient funds and unknown IDs', async () => {
    await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', `bad-${Math.random()}`)
      .send({ ...body(), amount: 'not-a-number' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', `insuff-${Math.random()}`)
      .send({ ...body(), amount: '9000.00' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', `uuid-${Math.random()}`)
      .send({ ...body(), initiatorAccountId: 'not-a-uuid' })
      .expect(400);

    await request(app.getHttpServer())
      .get('/payments/does-not-exist')
      .expect(404);
  });

  it('POST /payments twice with the same key returns the same Completed payment', async () => {
    const key = `api-${Math.random()}`;
    const first = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', key).send(body()).expect(201);
    const second = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', key).send(body()).expect(201);
    expect(second.body.reference).toBe(first.body.reference);
    expect(first.body.status).toBe('Completed');
  });

  it('POST /payments/inquire returns amount, fee and total', async () => {
    const res = await request(app.getHttpServer())
      .post('/payments/inquire')
      .send({ billerServiceId: electroServiceId, serviceInputs: { meterNumber: '1001' } })
      .expect(200);
    expect(res.body).toEqual({
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      customerName: 'Sara',
    });
  });

  it('POST /billers/TOPUPNET/callback completes a pending top-up and ignores duplicates', async () => {
    const created = await request(app.getHttpServer())
      .post('/payments')
      .set('Idempotency-Key', `topup-${Math.random()}`)
      .send({
        initiatorAccountId: accountId,
        payerWalletId: walletId,
        billerServiceId: topupServiceId,
        serviceInputs: { phoneNumber: '01000000000' },
        amount: '50.00',
      })
      .expect(201);
    expect(created.body.status).toBe('SentToBiller');

    const cb = { eventId: `e-${Math.random()}`, reference: created.body.reference, status: 'success' };
    const first = await request(app.getHttpServer()).post('/billers/TOPUPNET/callback').send(cb).expect(200);
    const second = await request(app.getHttpServer()).post('/billers/TOPUPNET/callback').send(cb).expect(200);
    expect(first.body).toEqual({ status: 'applied' });
    expect(second.body).toEqual({ status: 'duplicate' });
  });

  it('GET /billers lists active billers and GET /payments/:reference returns status', async () => {
    const list = await request(app.getHttpServer()).get('/billers').expect(200);
    expect(list.body.length).toBeGreaterThanOrEqual(3);

    const created = await request(app.getHttpServer())
      .post('/payments').set('Idempotency-Key', `get-${Math.random()}`).send(body()).expect(201);
    const res = await request(app.getHttpServer())
      .get(`/payments/${created.body.reference}`).expect(200);
    expect(res.body).toMatchObject({ reference: created.body.reference, status: 'Completed' });
  });

  it('serves an OpenAPI document that lists payment and biller endpoints', async () => {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('PayLink').build());
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/payments',
        '/payments/inquire',
        '/payments/{reference}',
        '/payments/{reference}/requery',
        '/billers',
        '/billers/{code}/callback',
      ]),
    );
  });
});
