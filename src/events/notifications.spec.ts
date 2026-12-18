import { EventBus } from './event-bus';
import { NotificationService } from './notification.service';

describe('EventBus & Notifications Observer + Retry (Step 6 / Hard Case 5)', () => {
  it('delivers both SMS and Push when providers succeed', async () => {
    const bus = new EventBus();
    const smsSend = jest.fn().mockResolvedValue(undefined);
    const pushSend = jest.fn().mockResolvedValue(undefined);

    const notifier = new NotificationService({ send: smsSend }, { send: pushSend }, 3);
    notifier.registerOn(bus);

    const result = await bus.publish({
      eventId: 'evt-1',
      type: 'payment.completed',
      occurredAt: '2026-12-18T00:00:00.000Z',
      payload: {
        paymentId: 'PAY-1',
        accountId: 'ACC-1',
        amount: '150.00',
        status: 'completed',
        phone: '+201000000000',
        deviceToken: 'dev-token-1',
      },
    });

    expect(result.deliveredTo).toBe(1);
    expect(smsSend).toHaveBeenCalledTimes(1);
    expect(pushSend).toHaveBeenCalledTimes(1);
    expect(notifier.records.every((r) => r.status === 'delivered')).toBe(true);
  });

  it('retries SMS 3 times then marks it undelivered while push still succeeds', async () => {
    const bus = new EventBus();
    const smsSend = jest.fn().mockRejectedValue(new Error('SMS gateway down'));
    const pushSend = jest.fn().mockResolvedValue(undefined);

    const notifier = new NotificationService({ send: smsSend }, { send: pushSend }, 3);
    notifier.registerOn(bus);

    await bus.publish({
      eventId: 'evt-2',
      type: 'payment.completed',
      occurredAt: '2026-12-18T00:01:00.000Z',
      payload: {
        paymentId: 'PAY-2',
        accountId: 'ACC-2',
        amount: '200.00',
        status: 'completed',
        phone: '+201111111111',
        deviceToken: 'dev-token-2',
      },
    });

    expect(smsSend).toHaveBeenCalledTimes(3);
    expect(pushSend).toHaveBeenCalledTimes(1);

    const smsRecord = notifier.records.find((r) => r.channel === 'sms');
    const pushRecord = notifier.records.find((r) => r.channel === 'push');

    expect(smsRecord?.status).toBe('undelivered');
    expect(smsRecord?.attempts).toBe(3);
    expect(pushRecord?.status).toBe('delivered');
    expect(pushRecord?.attempts).toBe(1);
  });
});
