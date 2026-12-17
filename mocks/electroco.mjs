import { pathToFileURL } from 'node:url';
import { delay, readBody, sendJson, startMockServer } from './server.mjs';

// In-memory store of processed references so re-queries return the exact outcome.
const payments = new Map();
const bills = new Map([
  ['1001', { amountDue: '350.00', customerName: 'Sara Ali' }],
  ['1002', { amountDue: '120.50', customerName: 'Omar Hassan' }],
]);

export function createElectroCoHandler(env = process.env) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }

    const headerDelay = Number(req.headers['x-mock-delay-ms'] ?? env.MOCK_DELAY_MS ?? 0);
    await delay(headerDelay);

    if (req.method === 'GET' && url.pathname.startsWith('/v1/bills/')) {
      const meter = decodeURIComponent(url.pathname.slice('/v1/bills/'.length));
      if (meter === 'unknown' || meter === '404') {
        return sendJson(res, 404, { errorCode: 'NOT_FOUND', message: 'Meter not found' });
      }
      const bill = bills.get(meter) ?? { amountDue: '350.00', customerName: `Customer ${meter}` };
      return sendJson(res, 200, { meterNumber: meter, ...bill });
    }

    if (req.method === 'POST' && url.pathname === '/v1/payments') {
      const body = JSON.parse(await readBody(req) || '{}');
      const meter = String(body.meterNumber ?? '');

      if (meter.startsWith('slow')) {
        await delay(Number(env.MOCK_SLOW_MS ?? 12_000));
      }
      if (req.headers['x-mock-status'] === '500' || meter === 'error500') {
        return sendJson(res, 500, { error: 'ElectroCo internal fault' });
      }

      if (payments.has(body.reference)) {
        return sendJson(res, 200, payments.get(body.reference));
      }

      const shouldFail =
        req.headers['x-mock-fail'] === 'true' ||
        env.MOCK_FAIL === 'true' ||
        meter.startsWith('fail');

      const record = shouldFail
        ? { status: 'REJECTED', errorCode: 'METER_SUSPENDED', message: 'Meter account is suspended' }
        : { status: 'PAID', receiptNumber: `EL-${Date.now()}-${payments.size + 1}` };

      payments.set(body.reference, record);
      return sendJson(res, 200, record);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/v1/payments/')) {
      const ref = decodeURIComponent(url.pathname.slice('/v1/payments/'.length));
      const record = payments.get(ref);
      if (!record) return sendJson(res, 404, { errorCode: 'NOT_FOUND' });
      return sendJson(res, 200, record);
    }

    sendJson(res, 404, { error: 'Not found' });
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockServer('electroco-mock', 4001, createElectroCoHandler());
}
