import { DomainEvent, EventBus } from './event-bus';

export interface PaymentEventPayload {
  paymentId: string;
  accountId: string;
  amount: string;
  status: 'completed' | 'failed';
  phone?: string;
  deviceToken?: string;
}

export interface NotificationChannel {
  send(message: { to: string; body: string; paymentId: string }): Promise<void>;
}

export interface NotificationRecord {
  paymentId: string;
  channel: 'sms' | 'push';
  recipient: string;
  status: 'delivered' | 'undelivered';
  attempts: number;
  lastError?: string;
  recordedAt: string;
}

export class NotificationService {
  public readonly records: NotificationRecord[] = [];
  private readonly maxRetries: number;

  constructor(
    private readonly smsChannel: NotificationChannel,
    private readonly pushChannel: NotificationChannel,
    maxRetries = 3,
  ) {
    this.maxRetries = maxRetries;
  }

  registerOn(bus: EventBus): void {
    bus.subscribe<PaymentEventPayload>('payment.completed', (event) => this.handlePaymentEvent(event));
    bus.subscribe<PaymentEventPayload>('payment.failed', (event) => this.handlePaymentEvent(event));
  }

  async handlePaymentEvent(event: DomainEvent<PaymentEventPayload>): Promise<void> {
    const { paymentId, amount, status, phone, deviceToken } = event.payload;
    const body =
      status === 'completed'
        ? `Payment ${paymentId} of ${amount} completed.`
        : `Payment ${paymentId} of ${amount} failed.`;

    await Promise.all([
      this.sendWithRetry('sms', phone ?? 'unknown-phone', paymentId, body, this.smsChannel),
      this.sendWithRetry('push', deviceToken ?? 'unknown-device', paymentId, body, this.pushChannel),
    ]);
  }

  private async sendWithRetry(
    channel: 'sms' | 'push',
    recipient: string,
    paymentId: string,
    body: string,
    provider: NotificationChannel,
  ): Promise<NotificationRecord> {
    let lastError: string | undefined;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        await provider.send({ to: recipient, body, paymentId });
        const record: NotificationRecord = {
          paymentId,
          channel,
          recipient,
          status: 'delivered',
          attempts: attempt,
          recordedAt: new Date().toISOString(),
        };
        this.records.push(record);
        return record;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    const failedRecord: NotificationRecord = {
      paymentId,
      channel,
      recipient,
      status: 'undelivered',
      attempts: this.maxRetries,
      lastError,
      recordedAt: new Date().toISOString(),
    };
    this.records.push(failedRecord);
    return failedRecord;
  }
}
