import { Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { BillerConfig } from '../billers/biller.config';
import { Transaction } from '../wallet/wallet.service';
import { PaymentProcessor } from './payment-processor';
import { RequeryPaymentCommand } from './retry-command';

/**
 * Periodically finds Unknown payments whose retry time has arrived and runs
 * each one as a RequeryPaymentCommand.
 */
export class RetryWorker implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RetryWorker.name);
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(
    private readonly transaction: Transaction,
    private readonly processor: PaymentProcessor,
    private readonly config: BillerConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  onModuleInit() {
    if (!this.config.retryWorkerEnabled) return;
    this.timer = setInterval(() => {
      void this.runDue().catch((err) =>
        this.logger.error(`Retry sweep failed: ${(err as Error).message}`),
      );
    }, this.config.retryPollMs);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Runs one sweep of due Unknown payments; returns how many were processed. */
  async runDue(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      const { rows } = await this.transaction((q) =>
        q.query<{ reference: string }>(
          `SELECT reference FROM payments
           WHERE status = 'Unknown' AND next_retry_at IS NOT NULL AND next_retry_at <= $1
           ORDER BY next_retry_at LIMIT 20`,
          [this.now()],
        ),
      );
      const commands = rows.map((r) => new RequeryPaymentCommand(r.reference, this.processor));
      for (const cmd of commands) {
        await cmd.execute();
      }
      return commands.length;
    } finally {
      this.busy = false;
    }
  }
}
