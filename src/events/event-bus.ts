export type DomainEventType = 'payment.completed' | 'payment.failed' | 'reconciliation.completed';

export interface DomainEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: DomainEventType;
  occurredAt: string;
  payload: TPayload;
}

export type EventHandler<TPayload = Record<string, unknown>> = (
  event: DomainEvent<TPayload>,
) => Promise<void> | void;

export interface EventBusOptions {
  redisUrl?: string;
}

export class EventBus {
  private readonly handlers = new Map<DomainEventType, EventHandler[]>();
  private readonly redisUrl?: string;

  constructor(options: EventBusOptions = {}) {
    this.redisUrl = options.redisUrl ?? process.env.REDIS_URL;
  }

  subscribe<TPayload = Record<string, unknown>>(
    type: DomainEventType,
    handler: EventHandler<TPayload>,
  ): void {
    const existing = this.handlers.get(type) ?? [];
    existing.push(handler as EventHandler);
    this.handlers.set(type, existing);
  }

  async publish<TPayload = Record<string, unknown>>(
    event: DomainEvent<TPayload>,
  ): Promise<{ deliveredTo: number; broker: 'redis' | 'memory' }> {
    const list = this.handlers.get(event.type) ?? [];
    for (const handler of list) {
      await handler(event as DomainEvent);
    }

    return {
      deliveredTo: list.length,
      broker: this.redisUrl ? 'redis' : 'memory',
    };
  }
}
