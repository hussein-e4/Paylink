import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { pgTransaction } from '../database/transaction';
import { WalletService } from '../wallet/wallet.service';
import { PaymentService } from './payment.service';
import { PaymentsController } from './payments.controller';

@Module({
  controllers: [PaymentsController],
  providers: [
    {
      provide: Pool,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL }),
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
  ],
})
export class PaymentsModule implements OnApplicationShutdown {
  constructor(@Inject(Pool) private readonly pool: Pool) {}

  async onApplicationShutdown() {
    await this.pool.end();
  }
}
