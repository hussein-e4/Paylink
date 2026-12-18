import { createServer } from 'node:net';
import { InProcessEventBus, RedisEventBus } from './event-bus';
import { decodeRespFrames, encodeRespCommand } from './redis-resp';

describe('EventBus (Observer & Broker evolution)', () => {
  it('InProcessEventBus notifies subscribed observers by event type', async () => {
    const bus = new InProcessEventBus();
    const seen: string[] = [];

    bus.subscribe('payment.completed', (e) => {
      seen.push(`obs1:${e.reference}`);
    });
    bus.subscribe('payment.completed', (e) => {
      seen.push(`obs2:${e.amount}`);
    });
    bus.subscribe('payment.failed', (e) => {
      seen.push(`fail:${e.reference}`);
    });

    await bus.publish({
      type: 'payment.completed',
      paymentId: 'p1',
      reference: 'ref-1',
      initiatorAccountId: 'a1',
      amount: '100.00',
      fee: '2.50',
      billerCode: 'ELECTROCO',
      occurredAt: '2026-12-18T10:00:00Z',
    });

    expect(seen).toEqual(['obs1:ref-1', 'obs2:100.00']);
  });

  it('isolates failing observers so others still receive the event', async () => {
    const bus = new InProcessEventBus();
    const seen: string[] = [];

    bus.subscribe('payment.failed', () => {
      throw new Error('provider down');
    });
    bus.subscribe('payment.failed', (e) => {
      seen.push(e.reason);
    });

    await bus.publish({
      type: 'payment.failed',
      paymentId: 'p2',
      reference: 'ref-2',
      initiatorAccountId: 'a1',
      amount: '50.00',
      reason: 'Water account is closed',
      billerCode: 'AQUACO',
      occurredAt: '2026-12-18T10:00:00Z',
    });

    expect(seen).toEqual(['Water account is closed']);
  });

  it('encodes and decodes Redis RESP commands and pub/sub messages', () => {
    const cmd = encodeRespCommand(['PUBLISH', 'paylink:events', '{"type":"x"}']);
    expect(cmd).toBe('*3\r\n$7\r\nPUBLISH\r\n$14\r\npaylink:events\r\n$12\r\n{"type":"x"}\r\n');

    const parsed = decodeRespFrames(
      Buffer.from('*3\r\n$7\r\nmessage\r\n$14\r\npaylink:events\r\n$12\r\n{"type":"x"}\r\n'),
    );
    expect(parsed.frames).toEqual([['message', 'paylink:events', '{"type":"x"}']]);
    expect(parsed.rest.length).toBe(0);
  });

  it('RedisEventBus publishes and delivers events through a Redis RESP server', async () => {
    const subscribers: Set<(channel: string, payload: string) => void> = new Set();
    const server = createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, rest } = decodeRespFrames(buf);
        buf = Buffer.from(rest);
        for (const frame of frames) {
          if (!Array.isArray(frame)) continue;
          const cmd = String(frame[0]).toUpperCase();
          if (cmd === 'SUBSCRIBE') {
            const channel = String(frame[1]);
            socket.write(encodeRespCommand(['subscribe', channel, '1']));
            const push = (ch: string, payload: string) => {
              if (ch === channel && !socket.destroyed) {
                socket.write(encodeRespCommand(['message', ch, payload]));
              }
            };
            subscribers.add(push);
            socket.on('close', () => subscribers.delete(push));
          } else if (cmd === 'PUBLISH') {
            const [, channel, payload] = frame as string[];
            for (const fn of subscribers) fn(channel, payload);
            socket.write(`:${subscribers.size}\r\n`);
          }
        }
      });
    });

    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const bus = new RedisEventBus(`redis://127.0.0.1:${port}`, 'paylink:test');

    try {
      const received = new Promise<string>((resolve) => {
        bus.subscribe('payment.completed', (e) => resolve(e.reference));
      });
      await bus.connectSubscriber();
      await bus.publish({
        type: 'payment.completed',
        paymentId: 'p3',
        reference: 'ref-redis',
        initiatorAccountId: 'a1',
        amount: '200.00',
        fee: '2.50',
        billerCode: 'ELECTROCO',
        occurredAt: '2026-12-18T10:00:00Z',
      });
      await expect(received).resolves.toBe('ref-redis');
    } finally {
      await bus.close();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
