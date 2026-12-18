import { Inject, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { AdminController } from '../admin/admin.controller';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { BillerConfig, billerConfigFromEnv } from '../billers/biller.config';
import { BillersController } from '../billers/billers.controller';
import { pgTransaction } from '../database/transaction';
import { type EventBus, InProcessEventBus, RedisEventBus } from '../events/event-bus';
import {
  ConsoleNotificationSender, NotificationSender, NotificationService,
} from '../notifications/notification.service';
import { NotificationsController } from '../notifications/notifications.controller';
import { ReconciliationController } from '../reconciliation/reconciliation.controller';
import { ReconciliationService } from '../reconciliation/reconciliation.service';
import { AccountsController } from '../wallet/accounts.controller';
import { WalletService } from '../wallet/wallet.service';
import { WalletsController } from '../wallet/wallets.controller';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';
import { RetryWorker } from './retry-worker';

@Module({
  controllers: [
    PaymentsController,
    BillersController,
    AccountsController,
    WalletsController,
    NotificationsController,
    ReconciliationController,
    AdminController,
  ],
  providers: [
    {
      provide: Pool,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL }),
    },
    {
      provide: 'PG_TRANSACTION',
      useFactory: (pool: Pool) => pgTransaction(pool),
      inject: [Pool],
    },
    {
      provide: 'EVENT_BUS',
      useFactory: () =>
        process.env.REDIS_URL
          ? new RedisEventBus(process.env.REDIS_URL)
          : new InProcessEventBus(),
    },
    {
      provide: WalletService,
      useFactory: (pool: Pool) => new WalletService(pgTransaction(pool)),
      inject: [Pool],
    },
    {
      provide: PaymentService,
      useFactory: (pool: Pool, wallets: WalletService) =>
        new PaymentService(pgTransaction(pool), wallets),
      inject: [Pool, WalletService],
    },
    {
      provide: 'BILLER_CONFIG',
      useFactory: () => billerConfigFromEnv(),
    },
    {
      provide: BillerAdapterFactory,
      useFactory: (config: BillerConfig) => new BillerAdapterFactory(config),
      inject: ['BILLER_CONFIG'],
    },
    {
      provide: PaymentProcessor,
      useFactory: (
        pool: Pool,
        payments: PaymentService,
        wallets: WalletService,
        billers: BillerAdapterFactory,
        config: BillerConfig,
        bus: EventBus,
      ) => new PaymentProcessor(pgTransaction(pool), payments, wallets, billers, config, () => new Date(), bus),
      inject: [Pool, PaymentService, WalletService, BillerAdapterFactory, 'BILLER_CONFIG', 'EVENT_BUS'],
    },
    {
      provide: RetryWorker,
      useFactory: (pool: Pool, processor: PaymentProcessor, config: BillerConfig) =>
        new RetryWorker(pgTransaction(pool), processor, config),
      inject: [Pool, PaymentProcessor, 'BILLER_CONFIG'],
    },
    {
      provide: 'NOTIFICATION_SENDER',
      useFactory: () => new ConsoleNotificationSender(),
    },
    {
      provide: NotificationService,
      useFactory: (pool: Pool, sender: NotificationSender, bus: EventBus) =>
        new NotificationService(
          pgTransaction(pool),
          sender,
          bus,
          () => new Date(),
          Number(process.env.NOTIFICATION_RETRY_POLL_MS ?? 15_000),
          process.env.EVENT_CONSUME_LOCAL !== 'false' && process.env.NOTIFICATION_RETRY_WORKER !== 'off',
        ),
      inject: [Pool, 'NOTIFICATION_SENDER', 'EVENT_BUS'],
    },
    {
      provide: ReconciliationService,
      useFactory: (pool: Pool, payments: PaymentService, wallets: WalletService, bus: EventBus) =>
        new ReconciliationService(pgTransaction(pool), payments, wallets, bus),
      inject: [Pool, PaymentService, WalletService, 'EVENT_BUS'],
    },
  ],
})
export class PaymentsModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(Pool) private readonly pool: Pool,
    @Inject('EVENT_BUS') private readonly bus: EventBus,
    private readonly notifications: NotificationService,
    private readonly reconciliation: ReconciliationService,
  ) {}

  async onModuleInit() {
    if (process.env.EVENT_CONSUME_LOCAL === 'false') {
      // External worker service consumes domain events from the broker.
      this.notifications.onApplicationShutdown();
      this.reconciliation.onApplicationShutdown();
      return;
    }
    if (this.bus instanceof RedisEventBus) {
      await this.bus.connectSubscriber();
    }
  }

  async onApplicationShutdown() {
    if (this.bus instanceof RedisEventBus) {
      await this.bus.close();
    }
    await this.pool.end();
  }
}
