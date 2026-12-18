import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { AdminController } from '../admin/admin.controller';
import { AppController } from '../app.controller';
import { BillerAdapter } from '../billers/biller-adapter';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { billerConfigFromEnv } from '../billers/biller.config';
import { BillersController } from '../billers/billers.controller';
import { ApiExceptionFilter } from '../common/api-exception.filter';
import { InProcessEventBus } from '../events/event-bus';
import { NotificationService } from '../notifications/notification.service';
import { NotificationsController } from '../notifications/notifications.controller';
import { ReconciliationController } from '../reconciliation/reconciliation.controller';
import { ReconciliationService } from '../reconciliation/reconciliation.service';
import { schemaSql, seedSql } from '../testing/schema';
import { AccountsController } from '../wallet/accounts.controller';
import { WalletService } from '../wallet/wallet.service';
import { WalletsController } from '../wallet/wallets.controller';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';

describe('Full REST API & OpenAPI coverage (20+ endpoints)', () => {
  let db: PGlite;
  let app: INestApplication;
  let notifications: NotificationService;
  let reconciliation: ReconciliationService;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(schemaSql());
    await db.exec(seedSql());
    const tx = <T>(work: Parameters<typeof db.transaction<T>>[0]) => db.transaction(work);
    const bus = new InProcessEventBus();
    const wallets = new WalletService(tx);
    const payments = new PaymentService(tx, wallets);
    const config = billerConfigFromEnv({});
    const electro: BillerAdapter = {
      code: 'ELECTROCO',
      inquire: async () => ({ amount: '200.00', customerName: 'Sara' }),
      pay: async () => ({ kind: 'confirmed', billerReference: 'EL-FULL' }),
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
      () => new Date(),
      bus,
    );
    notifications = new NotificationService(tx, { send: async () => undefined }, bus, () => new Date(), 15_000, false);
    notifications.registerObservers();
    reconciliation = new ReconciliationService(tx, payments, wallets, bus);
    reconciliation.registerObservers();

    const moduleRef = await Test.createTestingModule({
      controllers: [
        AppController,
        AccountsController,
        WalletsController,
        BillersController,
        PaymentsController,
        NotificationsController,
        ReconciliationController,
        AdminController,
      ],
      providers: [
        { provide: 'PG_TRANSACTION', useValue: tx },
        { provide: WalletService, useValue: wallets },
        { provide: PaymentProcessor, useValue: processor },
        { provide: NotificationService, useValue: notifications },
        { provide: ReconciliationService, useValue: reconciliation },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter()));
    await app.init();
  }, 30000);

  afterAll(async () => {
    notifications.onApplicationShutdown();
    reconciliation.onApplicationShutdown();
    await app.close();
    await db.close();
  });

  it('exposes at least 20 documented REST endpoints in OpenAPI', () => {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('PayLink').build());
    const endpoints = Object.entries(doc.paths).flatMap(([path, ops]) =>
      Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(endpoints.length).toBeGreaterThanOrEqual(20);
  });

  it('returns 4xx instead of 500 for missing idempotency key, invalid inputs and unknown IDs', async () => {
    const server = app.getHttpServer();
    await request(server).get('/health').expect(200, { status: 'ok' });
    await request(server).post('/payments').send({}).expect(400);
    await request(server)
      .post('/payments')
      .set('Idempotency-Key', `bad-${Math.random()}`)
      .send({
        initiatorAccountId: 'not-a-uuid',
        payerWalletId: 'not-a-uuid',
        billerServiceId: 'not-a-uuid',
        serviceInputs: {},
        amount: 'bad',
      })
      .expect(400);
    await request(server).get('/payments/does-not-exist').expect(404);
  });

  it('supports end-to-end account, wallet, payment, callback, notification, reconciliation, support and admin flows', async () => {
    const server = app.getHttpServer();

    // 1. Register customer (FR-1) and upgrade to verified (FR-2)
    const acctRes = await request(server)
      .post('/accounts')
      .send({ loginIdentifier: `sara-${Math.random()}@paylink.eg`, role: 'customer' })
      .expect(201);
    const { accountId, walletId } = acctRes.body;
    expect(acctRes.body.verificationLevel).toBe('basic');

    const verified = await request(server).patch(`/accounts/${accountId}/verify`).expect(200);
    expect(verified.body.verificationLevel).toBe('verified');

    // 2. Top up wallet (FR-4) and check balance & transactions (FR-3)
    await request(server)
      .post(`/wallets/${walletId}/topup`)
      .set('Idempotency-Key', `t-${Math.random()}`)
      .send({ amount: '1000.00', fundingMethod: 'agent_cash' })
      .expect(200);

    const bal = await request(server).get(`/wallets/${walletId}`).expect(200);
    expect(bal.body).toEqual({ available: '1000.00', held: '0.00' });
    const txns = await request(server).get(`/wallets/${walletId}/transactions`).expect(200);
    expect(txns.body).toHaveLength(1);

    // 3. List billers (FR-7) and pay a bill idempotently (FR-9, FR-10)
    const billers = await request(server).get('/billers').expect(200);
    const electroSvc = billers.body.find((b: { billerCode: string }) => b.billerCode === 'ELECTROCO').serviceId;
    const topupSvc = billers.body.find((b: { billerCode: string }) => b.billerCode === 'TOPUPNET').serviceId;

    const payKey = `p-${Math.random()}`;
    const payBody = {
      initiatorAccountId: accountId,
      payerWalletId: walletId,
      billerServiceId: electroSvc,
      serviceInputs: { meterNumber: '1001' },
      amount: '200.00',
    };
    const paid = await request(server).post('/payments').set('Idempotency-Key', payKey).send(payBody).expect(201);
    const repeated = await request(server).post('/payments').set('Idempotency-Key', payKey).send(payBody).expect(201);
    expect(paid.body.status).toBe('Completed');
    expect(repeated.body.reference).toBe(paid.body.reference);

    // 3b. Async TopUpNet callback completes once and ignores duplicates (FR-14)
    const topupPay = await request(server)
      .post('/payments')
      .set('Idempotency-Key', `topup-${Math.random()}`)
      .send({
        initiatorAccountId: accountId,
        payerWalletId: walletId,
        billerServiceId: topupSvc,
        serviceInputs: { phoneNumber: '01000000000' },
        amount: '50.00',
      })
      .expect(201);
    expect(topupPay.body.status).toBe('SentToBiller');

    const cb = { eventId: `e-${Math.random()}`, reference: topupPay.body.reference, status: 'success' };
    const cb1 = await request(server).post('/billers/TOPUPNET/callback').send(cb).expect(200);
    const cb2 = await request(server).post('/billers/TOPUPNET/callback').send(cb).expect(200);
    expect(cb1.body).toEqual({ status: 'applied' });
    expect(cb2.body).toEqual({ status: 'duplicate' });

    // 4. Support searches payment history (FR-20) and checks notifications (FR-22)
    const hist = await request(server).get(`/payments/${paid.body.reference}/history`).expect(200);
    expect(hist.body.history.length).toBeGreaterThanOrEqual(4);

    const notifs = await request(server)
      .get('/notifications')
      .query({ paymentReference: paid.body.reference })
      .expect(200);
    expect(notifs.body).toHaveLength(2);

    // 5. Reconciliation (FR-26)
    const recon = await request(server)
      .post('/reconciliations')
      .send({
        billerCode: 'ELECTROCO',
        fileReference: `f-${Math.random()}`,
        settlementDate: new Date().toISOString().slice(0, 10),
        records: [{ paymentReference: paid.body.reference, amount: '200.00', outcome: 'paid' }],
      })
      .expect(201);
    expect(recon.body.issues).toEqual([]);

    // 6. Admin updates settings without redeploying (FR-24), views daily report (FR-28) & audit logs (FR-25)
    await request(server)
      .put('/admin/settings/fee_config')
      .send({ value: { fixed: '3.00' } })
      .expect(200);

    const inquiry = await request(server)
      .post('/payments/inquire')
      .send({ billerServiceId: electroSvc, serviceInputs: { meterNumber: '1001' } })
      .expect(200);
    expect(inquiry.body.fee).toBe('3.00');

    const report = await request(server).get('/admin/reports/daily').expect(200);
    expect(report.body.completedCount).toBe(2);
    expect(report.body.feesEarned).toBe('3.50');

    const logs = await request(server).get('/admin/audit-logs').expect(200);
    expect(logs.body.length).toBeGreaterThanOrEqual(3);

    // 7. Support blocks & unblocks account (FR-21)
    await request(server)
      .patch(`/accounts/${accountId}/block`)
      .send({ blocked: true, reason: 'suspicious' })
      .expect(200);
    await request(server)
      .post('/payments')
      .set('Idempotency-Key', `blocked-${Math.random()}`)
      .send({
        initiatorAccountId: accountId,
        payerWalletId: walletId,
        billerServiceId: electroSvc,
        serviceInputs: { meterNumber: '1001' },
        amount: '50.00',
      })
      .expect(400);
  });
});
