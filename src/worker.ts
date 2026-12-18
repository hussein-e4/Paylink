import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { pgTransaction } from './database/transaction';
import { RedisEventBus } from './events/event-bus';
import {
  ConsoleNotificationSender, NotificationService,
} from './notifications/notification.service';
import { PaymentService } from './payments/payment.service';
import { ReconciliationService } from './reconciliation/reconciliation.service';
import { WalletService } from './wallet/wallet.service';

/**
 * Standalone event-driven worker for Notifications and Reconciliation.
 * Connects to the Redis broker and processes payment/settlement events
 * independently of the HTTP API process.
 */
async function bootstrapWorker() {
  const logger = new Logger('PayLinkWorker');
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const tx = pgTransaction(pool);
  const bus = new RedisEventBus(redisUrl);
  const wallets = new WalletService(tx);
  const payments = new PaymentService(tx, wallets);
  const notifications = new NotificationService(tx, new ConsoleNotificationSender(), bus);
  const reconciliation = new ReconciliationService(tx, payments, wallets, bus);

  notifications.onModuleInit();
  reconciliation.onModuleInit();
  await bus.connectSubscriber();
  logger.log(`Worker connected to ${redisUrl} and listening for domain events`);

  const shutdown = async () => {
    logger.log('Shutting down worker...');
    notifications.onApplicationShutdown();
    reconciliation.onApplicationShutdown();
    await bus.close();
    await pool.end();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void bootstrapWorker();
