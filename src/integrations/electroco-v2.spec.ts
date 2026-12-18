import {
  mapElectroCoV2Payload,
  signElectroCoV2Payload,
  toPiasters,
  verifyElectroCoV2Signature,
} from './electroco-v2.adapter';

describe('ElectroCo API v2 Adapter (Step 6)', () => {
  it('converts amounts accurately to integer piasters', () => {
    expect(toPiasters('125.50')).toBe(12550);
    expect(toPiasters(19.99)).toBe(1999);
  });

  it('maps v1 fields to v2 payload without leaking legacy keys', () => {
    const payload = mapElectroCoV2Payload({
      accountNumber: 'SUB-100',
      amount: '250.75',
      referenceId: 'REF-9',
    });

    expect(payload).toEqual({
      subscriber_ref: 'SUB-100',
      amount_piasters: 25075,
      currency: 'EGP',
      client_reference: 'REF-9',
      api_version: 'v2',
    });
  });

  it('signs and verifies HMAC-SHA256 payloads', () => {
    const payload = mapElectroCoV2Payload({
      accountNumber: 'SUB-100',
      amount: '50',
      referenceId: 'REF-10',
    });
    const secret = 'test-hmac-secret';
    const timestamp = '2026-12-18T00:00:00.000Z';

    const signed = signElectroCoV2Payload(payload, secret, timestamp);
    expect(signed.headers['X-ElectroCo-Version']).toBe('2.0');
    expect(
      verifyElectroCoV2Signature(
        payload,
        timestamp,
        signed.headers['X-ElectroCo-Signature'],
        secret,
      ),
    ).toBe(true);
  });
});
