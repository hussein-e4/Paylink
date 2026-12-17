import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { BillerAdapterFactory } from '../billers/biller-adapter.factory';
import { BillerConfig, billerConfigFromEnv } from '../billers/biller.config';
import { BillersController } from '../billers/billers.controller';
import { pgTransaction } from '../database/transaction';
import { WalletService } from '../wallet/wallet.service';
import { PaymentProcessor } from './payment-processor';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';
import { RetryWorker } from './retry-worker';

@Module({
  controllers: [PaymentsController, BillersController],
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
      ) => new PaymentProcessor(pgTransaction(pool), payments, wallets, billers, config),
      inject: [Pool, PaymentService, WalletService, BillerAdapterFactory, 'BILLER_CONFIG'],
    },
    {
      provide: RetryWorker,
      useFactory: (pool: Pool, processor: PaymentProcessor, config: BillerConfig) =>
        new RetryWorker(pgTransaction(pool), processor, config),
      inject: [Pool, PaymentProcessor, 'BILLER_CONFIG'],
    },
  ],
})
export class PaymentsModule implements OnApplicationShutdown {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
