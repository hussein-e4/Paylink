import { createHmac } from 'node:crypto';
import { Decimal } from 'decimal.js';
import {
  BillerAdapter, BillerInputError, BillerPayment, BillerProtocolError, BillInquiry,
  PayOutcome, QueryOutcome,
} from '../biller-adapter';
import { httpCall, parseJson, requiredInput } from '../http';

/**
 * ElectroCo API v2:
 * - Field names: clientTxnId, meterId, amountPiasters, paymentState, confirmationCode
 * - Amounts move from EGP strings to integer piasters (x100)
 * - Every request carries an HMAC-SHA256 signature over timestamp.method.path.body
 */
export class ElectroCoAdapter implements BillerAdapter {
  readonly code = 'ELECTROCO';

  constructor(
    private readonly baseUrl: string,
    private readonly signingSecret: string = process.env.ELECTROCO_SIGNING_SECRET ?? 'electroco-v2-secret',
  ) {}

  async inquire(inputs: Record<string, unknown>, signal: AbortSignal): Promise<BillInquiry> {
    const meter = requiredInput(inputs, 'meterNumber');
    const path = `/v2/accounts/${encodeURIComponent(meter)}/balance`;
    const reply = await this.signedCall('GET', path, undefined, signal);
    if (reply.status === 404) throw new BillerInputError('Meter number not found');
    const bill = parseJson<{ duePiasters?: number; subscriberFullName?: string }>(reply);
    if (typeof bill.duePiasters !== 'number') {
      throw new BillerProtocolError('ElectroCo v2 bill without duePiasters');
    }
    return {
      amount: new Decimal(bill.duePiasters).div(100).toFixed(2),
      customerName: bill.subscriberFullName,
    };
  }

  async pay(payment: BillerPayment, signal: AbortSignal): Promise<PayOutcome> {
    const payload = JSON.stringify({
      clientTxnId: payment.reference,
      meterId: requiredInput(payment.inputs, 'meterNumber'),
      amountPiasters: new Decimal(payment.amount)
        .times(100)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber(),
    });
    const reply = await this.signedCall('POST', '/v2/charges', payload, signal);
    return this.outcome(parseJson<ElectroCoV2Charge>(reply));
  }

  async query(reference: string, signal: AbortSignal): Promise<QueryOutcome> {
    const path = `/v2/charges/${encodeURIComponent(reference)}`;
    const reply = await this.signedCall('GET', path, undefined, signal);
    if (reply.status === 404) return { kind: 'not_found' };
    return this.outcome(parseJson<ElectroCoV2Charge>(reply));
  }

  private async signedCall(
    method: 'GET' | 'POST',
    path: string,
    body: string | undefined,
    signal: AbortSignal,
  ) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', this.signingSecret)
      .update(`${timestamp}.${method}.${path}.${body ?? ''}`)
      .digest('hex');

    const headers: Record<string, string> = {
      'x-electroco-timestamp': timestamp,
      'x-electroco-signature': signature,
    };
    if (body !== undefined) headers['content-type'] = 'application/json';

    const reply = await httpCall(`${this.baseUrl}${path}`, { method, headers, body }, signal);
    if (reply.status === 401 || reply.status === 403) {
      throw new BillerProtocolError(`ElectroCo v2 rejected signature (HTTP ${reply.status})`);
    }
    return reply;
  }

  private outcome(body: ElectroCoV2Charge): PayOutcome {
    if (body.paymentState === 'SETTLED') {
      return { kind: 'confirmed', billerReference: body.confirmationCode };
    }
    if (body.paymentState === 'DECLINED') {
      return {
        kind: 'refused',
        code: body.reasonCode ?? 'DECLINED',
        reason: body.reasonText ?? 'ElectroCo refused the payment',
      };
    }
    throw new BillerProtocolError(`Unexpected ElectroCo v2 state: ${String(body.paymentState)}`);
  }
}

interface ElectroCoV2Charge {
  paymentState?: 'SETTLED' | 'DECLINED';
  confirmationCode?: string;
  reasonCode?: string;
  reasonText?: string;
}
