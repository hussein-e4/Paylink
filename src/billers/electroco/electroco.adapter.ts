import {
  BillerAdapter, BillerInputError, BillerPayment, BillerProtocolError, BillInquiry,
  PayOutcome, QueryOutcome,
} from '../biller-adapter';
import { httpCall, parseJson, requiredInput } from '../http';

/** ElectroCo API v1: REST + JSON, amounts in pounds as decimal strings. */
export class ElectroCoAdapter implements BillerAdapter {
  readonly code = 'ELECTROCO';

  constructor(private readonly baseUrl: string) {}

  async inquire(inputs: Record<string, unknown>, signal: AbortSignal): Promise<BillInquiry> {
    const meter = requiredInput(inputs, 'meterNumber');
    const reply = await httpCall(
      `${this.baseUrl}/v1/bills/${encodeURIComponent(meter)}`, { method: 'GET' }, signal);
    if (reply.status === 404) throw new BillerInputError('Meter number not found');
    const bill = parseJson<{ amountDue?: string; customerName?: string }>(reply);
    if (!bill.amountDue) throw new BillerProtocolError('ElectroCo bill without amountDue');
    return { amount: bill.amountDue, customerName: bill.customerName };
  }

  async pay(payment: BillerPayment, signal: AbortSignal): Promise<PayOutcome> {
    const reply = await httpCall(`${this.baseUrl}/v1/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reference: payment.reference,
        meterNumber: requiredInput(payment.inputs, 'meterNumber'),
        amount: payment.amount,
      }),
    }, signal);
    return this.outcome(parseJson<ElectroCoPayment>(reply));
  }

  async query(reference: string, signal: AbortSignal): Promise<QueryOutcome> {
    const reply = await httpCall(
      `${this.baseUrl}/v1/payments/${encodeURIComponent(reference)}`, { method: 'GET' }, signal);
    if (reply.status === 404) return { kind: 'not_found' };
    return this.outcome(parseJson<ElectroCoPayment>(reply));
  }

  private outcome(body: ElectroCoPayment): PayOutcome {
    if (body.status === 'PAID') return { kind: 'confirmed', billerReference: body.receiptNumber };
    if (body.status === 'REJECTED') {
      return {
        kind: 'refused',
        code: body.errorCode ?? 'REJECTED',
        reason: body.message ?? 'ElectroCo refused the payment',
      };
    }
    throw new BillerProtocolError(`Unexpected ElectroCo status: ${String(body.status)}`);
  }
}

interface ElectroCoPayment {
  status?: 'PAID' | 'REJECTED';
  receiptNumber?: string;
  errorCode?: string;
  message?: string;
}
