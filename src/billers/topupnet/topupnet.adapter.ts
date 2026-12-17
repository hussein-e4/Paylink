import {
  BillerAdapter, BillerPayment, BillerProtocolError, BillInquiry, CallbackEvent,
  PayOutcome, QueryOutcome,
} from '../biller-adapter';
import { httpCall, parseJson, requiredInput } from '../http';

/**
 * TopUpNet: REST + JSON, asynchronous. A top-up is first "accepted"; the final
 * "success" or "failed" arrives on our callback URL minutes later.
 */
export class TopUpNetAdapter implements BillerAdapter {
  readonly code = 'TOPUPNET';

  constructor(
    private readonly baseUrl: string,
    private readonly callbackUrl: string,
  ) {}

  /** No bill for a top-up: the customer chooses the amount. */
  inquire(inputs: Record<string, unknown>): Promise<BillInquiry> {
    requiredInput(inputs, 'phoneNumber');
    return Promise.resolve({ amount: null });
  }

  async pay(payment: BillerPayment, signal: AbortSignal): Promise<PayOutcome> {
    const reply = await httpCall(`${this.baseUrl}/api/topups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reference: payment.reference,
        msisdn: requiredInput(payment.inputs, 'phoneNumber'),
        amount: payment.amount,
        callbackUrl: this.callbackUrl,
      }),
    }, signal);
    const body = parseJson<{ status?: string; reason?: string; errorCode?: string }>(reply);
    if (body.status === 'accepted') return { kind: 'pending' };
    return this.outcome(body);
  }

  async query(reference: string, signal: AbortSignal): Promise<QueryOutcome> {
    const reply = await httpCall(
      `${this.baseUrl}/api/topups/${encodeURIComponent(reference)}`, { method: 'GET' }, signal);
    if (reply.status === 404) return { kind: 'not_found' };
    const body = parseJson<{ status?: string; reason?: string; errorCode?: string }>(reply);
    if (body.status === 'pending' || body.status === 'accepted') return { kind: 'pending' };
    return this.outcome(body);
  }

  parseCallback(body: unknown): CallbackEvent {
    const b = (body ?? {}) as Record<string, unknown>;
    if (typeof b.eventId !== 'string' || typeof b.reference !== 'string') {
      throw new BillerProtocolError('TopUpNet callback without eventId or reference');
    }
    return { eventId: b.eventId, reference: b.reference, outcome: this.outcome(b) };
  }

  private outcome(body: { status?: unknown; reason?: unknown; errorCode?: unknown; transactionId?: unknown }): PayOutcome {
    if (body.status === 'success') {
      return {
        kind: 'confirmed',
        billerReference: typeof body.transactionId === 'string' ? body.transactionId : undefined,
      };
    }
    if (body.status === 'failed' || body.status === 'rejected') {
      return {
        kind: 'refused',
        code: typeof body.errorCode === 'string' ? body.errorCode : 'TOPUP_FAILED',
        reason: typeof body.reason === 'string' ? body.reason : 'Mobile top-up failed',
      };
    }
    throw new BillerProtocolError(`Unexpected TopUpNet status: ${String(body.status)}`);
  }
}
