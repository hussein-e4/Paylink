import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ElectroCoV1PaymentRequest {
  accountNumber: string;
  amount: string | number;
  currency?: string;
  referenceId: string;
}

export interface ElectroCoV2Payload {
  subscriber_ref: string;
  amount_piasters: number;
  currency: string;
  client_reference: string;
  api_version: 'v2';
}

export interface ElectroCoV2SignedRequest {
  payload: ElectroCoV2Payload;
  headers: {
    'X-ElectroCo-Version': '2.0';
    'X-ElectroCo-Signature': string;
    'X-ElectroCo-Timestamp': string;
  };
}

export function toPiasters(amount: string | number): number {
  const numeric = typeof amount === 'number' ? amount : Number(amount);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    throw new Error('Invalid ElectroCo amount');
  }
  return Math.round(numeric * 100);
}

export function mapElectroCoV2Payload(req: ElectroCoV1PaymentRequest): ElectroCoV2Payload {
  return {
    subscriber_ref: req.accountNumber.trim(),
    amount_piasters: toPiasters(req.amount),
    currency: (req.currency ?? 'EGP').toUpperCase(),
    client_reference: req.referenceId.trim(),
    api_version: 'v2',
  };
}

export function signElectroCoV2Payload(
  payload: ElectroCoV2Payload,
  secret: string,
  timestamp: string = new Date().toISOString(),
): ElectroCoV2SignedRequest {
  if (!secret) {
    throw new Error('ELECTROCO_HMAC_SECRET is required');
  }
  const canonical = `${timestamp}.${JSON.stringify(payload)}`;
  const signature = createHmac('sha256', secret).update(canonical).digest('hex');

  return {
    payload,
    headers: {
      'X-ElectroCo-Version': '2.0',
      'X-ElectroCo-Signature': signature,
      'X-ElectroCo-Timestamp': timestamp,
    },
  };
}

export function verifyElectroCoV2Signature(
  payload: ElectroCoV2Payload,
  timestamp: string,
  signature: string,
  secret: string,
): boolean {
  const expected = signElectroCoV2Payload(payload, secret, timestamp).headers['X-ElectroCo-Signature'];
  const left = Buffer.from(signature, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}
