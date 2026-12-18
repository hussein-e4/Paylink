import { Logger } from '@nestjs/common';
import { Socket } from 'node:net';
import { decodeRespFrames, encodeRespCommand, RespValue } from './redis-resp';

export type DomainEvent =
  | {
      type: 'payment.completed';
      paymentId: string;
      reference: string;
      initiatorAccountId: string;
      amount: string;
      fee: string;
      billerCode: string;
      occurredAt: string;
    }
  | {
      type: 'payment.failed';
      paymentId: string;
      reference: string;
      initiatorAccountId: string;
      amount: string;
      reason: string;
      billerCode: string;
      occurredAt: string;
    }
  | {
      type: 'settlement.uploaded';
      settlementFileId: string;
      billerCode: string;
      fileReference: string;
      occurredAt: string;
    };

export type EventHandler<T extends DomainEvent = DomainEvent> = (
  event: T,
) => Promise<void> | void;

/** Observer pattern / Event Bus abstraction: decouples producers from consumers. */
export interface EventBus {
  publish(event: DomainEvent): Promise<void>;
  subscribe<T extends DomainEvent['type']>(
    type: T,
    handler: EventHandler<Extract<DomainEvent, { type: T }>>,
  ): () => void;
}

/** Dispatches a received event to all matching observers without letting one fail others. */
async function dispatchToObservers(
  handlers: Map<DomainEvent['type'], Set<EventHandler>>,
  event: DomainEvent,
  logger: Logger,
): Promise<void> {
  const list = handlers.get(event.type);
  if (!list?.size) return;
  for (const handler of list) {
    try {
      await handler(event);
    } catch (error) {
      logger.error(`Observer for ${event.type} failed: ${(error as Error).message}`);
    }
  }
}

/** In-process Observer bus used in tests and single-process runs. */
export class InProcessEventBus implements EventBus {
  private readonly logger = new Logger(InProcessEventBus.name);
  private readonly handlers = new Map<DomainEvent['type'], Set<EventHandler>>();

  subscribe<T extends DomainEvent['type']>(
    type: T,
    handler: EventHandler<Extract<DomainEvent, { type: T }>>,
  ): () => void {
    const set = this.handlers.get(type) ?? new Set<EventHandler>();
    const wrapped = handler as EventHandler;
    set.add(wrapped);
    this.handlers.set(type, set);
    return () => set.delete(wrapped);
  }

  async publish(event: DomainEvent): Promise<void> {
    await dispatchToObservers(this.handlers, event, this.logger);
  }
}

/**
 * Broker-backed EventBus over Redis Pub/Sub (used in docker-compose to evolve
 * Notifications and Reconciliation into an event-driven / worker architecture).
 */
export class RedisEventBus implements EventBus {
  private readonly logger = new Logger(RedisEventBus.name);
  private readonly handlers = new Map<DomainEvent['type'], Set<EventHandler>>();
  private readonly host: string;
  private readonly port: number;
  private subSocket: Socket | null = null;
  private closed = false;

  constructor(
    redisUrl: string,
    private readonly channel = 'paylink:events',
  ) {
    const parsed = new URL(redisUrl);
    this.host = parsed.hostname;
    this.port = Number(parsed.port || 6379);
  }

  subscribe<T extends DomainEvent['type']>(
    type: T,
    handler: EventHandler<Extract<DomainEvent, { type: T }>>,
  ): () => void {
    const set = this.handlers.get(type) ?? new Set<EventHandler>();
    const wrapped = handler as EventHandler;
    set.add(wrapped);
    this.handlers.set(type, set);
    return () => set.delete(wrapped);
  }

  async publish(event: DomainEvent): Promise<void> {
    const payload = JSON.stringify(event);
    await new Promise<void>((resolve, reject) => {
      const sock = new Socket();
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        sock.destroy();
        if (err) reject(err);
        else resolve();
      };
      sock.once('error', done);
      sock.connect(this.port, this.host, () => {
        sock.write(encodeRespCommand(['PUBLISH', this.channel, payload]));
      });
      sock.once('data', () => done());
    });
  }

  /** Opens the subscriber TCP connection and waits for Redis SUBSCRIBE confirmation. */
  async connectSubscriber(): Promise<void> {
    if (this.subSocket) return;
    await new Promise<void>((resolve, reject) => {
      const sock = new Socket();
      this.subSocket = sock;
      let buf: Buffer = Buffer.alloc(0);
      let ready = false;

      sock.once('error', (err) => {
        if (!ready) reject(err);
        else if (!this.closed) this.logger.error(`Redis subscriber error: ${err.message}`);
      });
      sock.connect(this.port, this.host, () => {
        sock.write(encodeRespCommand(['SUBSCRIBE', this.channel]));
      });
      sock.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, rest } = decodeRespFrames(buf);
        buf = Buffer.from(rest);
        for (const frame of frames) {
          if (!Array.isArray(frame)) continue;
          const kind = String(frame[0]).toLowerCase();
          if (kind === 'subscribe' && !ready) {
            ready = true;
            resolve();
          } else if (kind === 'message') {
            void this.handleMessage(frame);
          }
        }
      });
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const sock = this.subSocket;
    this.subSocket = null;
    if (sock && !sock.destroyed) {
      await new Promise<void>((resolve) => {
        sock.once('close', () => resolve());
        sock.destroy();
      });
    }
  }

  private async handleMessage(frame: RespValue[]): Promise<void> {
    const raw = frame[2];
    if (typeof raw !== 'string') return;
    try {
      const event = JSON.parse(raw) as DomainEvent;
      await dispatchToObservers(this.handlers, event, this.logger);
    } catch (error) {
      this.logger.error(`Invalid event payload from Redis: ${(error as Error).message}`);
    }
  }
}
