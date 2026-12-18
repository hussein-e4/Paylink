import { Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { EventBus } from '../events/event-bus';
import { Transaction } from '../wallet/wallet.service';

export type NotificationChannel = 'sms' | 'push' | 'email';

export interface NotificationSender {
  send(channel: NotificationChannel, recipient: string, message: string): Promise<void>;
}

/**
 * Default delivery adapter for local runs and Docker.
 * Setting SMS_PROVIDER_DOWN=true lets us demonstrate hard case 5 live.
 */
export class ConsoleNotificationSender implements NotificationSender {
  private readonly logger = new Logger(ConsoleNotificationSender.name);

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async send(channel: NotificationChannel, recipient: string, message: string): Promise<void> {
    if (channel === 'sms' && this.env.SMS_PROVIDER_DOWN === 'true') {
      throw new Error('SMS provider unavailable');
    }
    this.logger.log(`[${channel.toUpperCase()}] -> ${recipient}: ${message}`);
  }
}

export interface NotificationView {
  id: string;
  paymentReference: string;
  channel: string;
  templateCode: string;
  status: string;
  retryCount: number;
  lastError: string | null;
  message: string;
  createdAt: Date;
}

const TEMPLATES = {
  PAYMENT_COMPLETED: (ref: string, amount: string, biller: string) =>
    `Payment ${ref} for ${biller} (${amount} EGP) is completed.`,
  PAYMENT_FAILED: (ref: string, amount: string, biller: string, reason: string) =>
    `Payment ${ref} for ${biller} (${amount} EGP) failed: ${reason}. Any held funds were released.`,
};

export const MAX_NOTIFICATION_RETRIES = 3;
const RETRY_DELAY_MS = 60_000;

/**
 * Observer pattern: subscribes to payment outcome events, records SMS/push
 * notifications, and retries failed deliveries up to 3 times before marking
 * them undelivered (FR-22, FR-23, hard case 5).
 */
export class NotificationService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(NotificationService.name);
  private unsubscribers: Array<() => void> = [];
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly transaction: Transaction,
    private readonly sender: NotificationSender,
    private readonly bus: EventBus,
    private readonly now: () => Date = () => new Date(),
    private readonly pollMs: number = Number(process.env.NOTIFICATION_RETRY_POLL_MS ?? 15_000),
    private readonly workerEnabled: boolean = process.env.NOTIFICATION_RETRY_WORKER !== 'off',
  ) {}

  onModuleInit() {
    this.registerObservers();
    if (!this.workerEnabled) return;
    this.timer = setInterval(() => {
      void this.retryDue().catch((err) =>
        this.logger.error(`Notification retry sweep failed: ${(err as Error).message}`),
      );
    }, this.pollMs);
    this.timer.unref();
  }

  onApplicationShutdown() {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  registerObservers(): void {
    if (this.unsubscribers.length > 0) return;
    this.unsubscribers.push(
      this.bus.subscribe('payment.completed', (e) =>
        this.notifyAll(
          e.paymentId,
          e.initiatorAccountId,
          'PAYMENT_COMPLETED',
          TEMPLATES.PAYMENT_COMPLETED(e.reference, e.amount, e.billerCode),
        ),
      ),
      this.bus.subscribe('payment.failed', (e) =>
        this.notifyAll(
          e.paymentId,
          e.initiatorAccountId,
          'PAYMENT_FAILED',
          TEMPLATES.PAYMENT_FAILED(e.reference, e.amount, e.billerCode, e.reason),
        ),
      ),
    );
  }

  private async notifyAll(
    paymentId: string,
    accountId: string,
    templateCode: string,
    message: string,
  ): Promise<void> {
    const recipient = await this.recipientOf(accountId);
    for (const channel of ['sms', 'push'] as const) {
      await this.dispatchOne(paymentId, accountId, recipient, channel, templateCode, message);
    }
  }

  private async dispatchOne(
    paymentId: string,
    accountId: string,
    recipient: string,
    channel: NotificationChannel,
    templateCode: string,
    message: string,
  ): Promise<void> {
    const inserted = await this.transaction((q) =>
      q.query<{ id: string }>(
        `INSERT INTO notifications (payment_id, recipient_account_id, channel, template_code, status, message)
         VALUES ($1, $2, $3, $4, 'pending', $5)
         ON CONFLICT (payment_id, channel, template_code) DO NOTHING
         RETURNING id`,
        [paymentId, accountId, channel, templateCode, message],
      ),
    );
    if (!inserted.rows[0]) return;
    const id = inserted.rows[0].id;

    try {
      await this.sender.send(channel, recipient, message);
      await this.transaction((q) =>
        q.query(`UPDATE notifications SET status = 'sent' WHERE id = $1`, [id]),
      );
    } catch (error) {
      const next = new Date(this.now().getTime() + RETRY_DELAY_MS);
      await this.transaction((q) =>
        q.query(
          `UPDATE notifications
           SET status = 'retrying', retry_count = 0, last_error = $2, next_retry_at = $3
           WHERE id = $1`,
          [id, (error as Error).message, next],
        ),
      );
    }
  }

  /** Retries due failed notifications up to 3 times, then marks undelivered. */
  async retryDue(): Promise<number> {
    const { rows } = await this.transaction((q) =>
      q.query<{
        id: string;
        channel: NotificationChannel;
        message: string;
        retry_count: number;
        login_identifier: string;
      }>(
        `SELECT n.id, n.channel, n.message, n.retry_count, a.login_identifier
         FROM notifications n
         JOIN accounts a ON a.id = n.recipient_account_id
         WHERE n.status = 'retrying' AND n.next_retry_at IS NOT NULL AND n.next_retry_at <= $1
         ORDER BY n.next_retry_at LIMIT 50`,
        [this.now()],
      ),
    );

    for (const row of rows) {
      try {
        await this.sender.send(row.channel, row.login_identifier, row.message);
        await this.transaction((q) =>
          q.query(
            `UPDATE notifications
             SET status = 'sent', last_error = NULL, next_retry_at = NULL
             WHERE id = $1`,
            [row.id],
          ),
        );
      } catch (error) {
        const nextRetry = row.retry_count + 1;
        const exhausted = nextRetry >= MAX_NOTIFICATION_RETRIES;
        const nextAt = exhausted ? null : new Date(this.now().getTime() + RETRY_DELAY_MS);
        await this.transaction((q) =>
          q.query(
            `UPDATE notifications
             SET status = $2, retry_count = $3, last_error = $4, next_retry_at = $5
             WHERE id = $1`,
            [
              row.id,
              exhausted ? 'undelivered' : 'retrying',
              nextRetry,
              (error as Error).message,
              nextAt,
            ],
          ),
        );
      }
    }
    return rows.length;
  }

  async list(filter: { paymentReference?: string; status?: string } = {}): Promise<NotificationView[]> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.paymentReference) {
      params.push(filter.paymentReference);
      conditions.push(`p.reference = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`n.status = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const { rows } = await this.transaction((q) =>
      q.query<NotificationView>(
        `SELECT n.id, p.reference AS "paymentReference", n.channel,
                n.template_code AS "templateCode", n.status, n.retry_count AS "retryCount",
                n.last_error AS "lastError", n.message, n.created_at AS "createdAt"
         FROM notifications n
         JOIN payments p ON p.id = n.payment_id
         ${where}
         ORDER BY n.created_at, n.channel`,
        params,
      ),
    );
    return rows;
  }

  private async recipientOf(accountId: string): Promise<string> {
    const { rows } = await this.transaction((q) =>
      q.query<{ login_identifier: string }>(
        `SELECT login_identifier FROM accounts WHERE id = $1`,
        [accountId],
      ),
    );
    return rows[0]?.login_identifier ?? accountId;
  }
}
