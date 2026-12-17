import {
  BillerAdapter, BillerInputError, BillerPayment, BillerProtocolError, BillInquiry,
  PayOutcome, QueryOutcome,
} from '../biller-adapter';
import { httpCall, requiredInput } from '../http';
import { requireXmlValue, soapEnvelope, xmlValue } from '../xml';

/** AquaCo result codes, translated into reasons a customer can understand. */
export const AQUACO_REASONS: Record<string, string> = {
  '14': 'Subscriber number not found',
  '51': 'Amount is higher than the water bill',
  '57': 'Water account is closed',
  '91': 'Water company system error',
};

/** AquaCo: SOAP-style XML over HTTP, slow (2-4 s), its own field names and codes. */
export class AquaCoAdapter implements BillerAdapter {
  readonly code = 'AQUACO';

  constructor(private readonly baseUrl: string) {}

  async inquire(inputs: Record<string, unknown>, signal: AbortSignal): Promise<BillInquiry> {
    const xml = await this.call('GetBill', {
      SubscriberNo: requiredInput(inputs, 'subscriberNumber'),
    }, signal);
    const code = requireXmlValue(xml, 'Code');
    if (code !== '00') throw new BillerInputError(this.reason(code));
    return {
      amount: requireXmlValue(xml, 'DueAmount'),
      customerName: xmlValue(xml, 'SubscriberName'),
    };
  }

  async pay(payment: BillerPayment, signal: AbortSignal): Promise<PayOutcome> {
    const xml = await this.call('PayBill', {
      SubscriberNo: requiredInput(payment.inputs, 'subscriberNumber'),
      Amount: payment.amount,
      TxnRef: payment.reference,
    }, signal);
    const code = requireXmlValue(xml, 'Code');
    if (code === '00') return { kind: 'confirmed', billerReference: xmlValue(xml, 'ConfirmationId') };
    return { kind: 'refused', code: `AQUACO-${code}`, reason: this.reason(code) };
  }

  async query(reference: string, signal: AbortSignal): Promise<QueryOutcome> {
    const xml = await this.call('QueryTxn', { TxnRef: reference }, signal);
    const code = requireXmlValue(xml, 'Code');
    if (code === '00') return { kind: 'confirmed', billerReference: xmlValue(xml, 'ConfirmationId') };
    if (code === '25') return { kind: 'not_found' };
    return { kind: 'refused', code: `AQUACO-${code}`, reason: this.reason(code) };
  }

  private async call(operation: string, fields: Record<string, string>, signal: AbortSignal) {
    const reply = await httpCall(`${this.baseUrl}/aquaco/service`, {
      method: 'POST',
      headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: operation },
      body: soapEnvelope(operation, fields),
    }, signal);
    if (!reply.body.includes(`<${operation}Result>`)) {
      throw new BillerProtocolError(`AquaCo reply without ${operation}Result`);
    }
    return reply.body;
  }

  private reason(code: string): string {
    return AQUACO_REASONS[code] ?? `Water company refused the payment (code ${code})`;
  }
}
