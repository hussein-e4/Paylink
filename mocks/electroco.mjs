import { createHmac, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { delay, readBody, sendJson, startMockServer } from './server.mjs';

// In-memory store of processed clientTxnIds so re-queries return the exact outcome.
const payments = new Map();
const bills = new Map([
  ['1001', { duePiasters: 35000, subscriberFullName: 'Sara Ali' }],
  ['1002', { duePiasters: 12050, subscriberFullName: 'Omar Hassan' }],
]);

function verifySignature(req, urlPath, body, secret) {
  const ts = req.headers['x-electroco-timestamp'];
  const sig = req.headers['x-electroco-signature'];
  if (typeof ts !== 'string' || typeof sig !== 'string') return false;
  const expected = createHmac('sha256', secret)
    .update(`${ts}.${req.method}.${urlPath}.${body}`)
    .digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createElectroCoHandler(env = process.env) {
  const secret = env.ELECTROCO_SIGNING_SECRET ?? 'electroco-v2-secret';

  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }

    const bodyText = await readBody(req);
    if (!verifySignature(req, url.pathname + url.search, bodyText, secret)) {
      return sendJson(res, 401, { reasonCode: 'INVALID_SIGNATURE', reasonText: 'Bad HMAC signature' });
    }

    const headerDelay = Number(req.headers['x-mock-delay-ms'] ?? env.MOCK_DELAY_MS ?? 0);
    await delay(headerDelay);

    if (req.method === 'GET' && url.pathname.startsWith('/v2/accounts/') && url.pathname.endsWith('/balance')) {
      const meter = decodeURIComponent(
        url.pathname.slice('/v2/accounts/'.length, -'/balance'.length),
      );
      if (meter === 'unknown' || meter === '404') {
        return sendJson(res, 404, { reasonCode: 'NOT_FOUND', reasonText: 'Meter not found' });
      }
      const bill = bills.get(meter) ?? { duePiasters: 35000, subscriberFullName: `Customer ${meter}` };
      return sendJson(res, 200, { meterId: meter, ...bill });
    }

    if (req.method === 'POST' && url.pathname === '/v2/charges') {
      const body = JSON.parse(bodyText || '{}');
      const meter = String(body.meterId ?? '');

      if (meter.startsWith('slow')) {
        await delay(Number(env.MOCK_SLOW_MS ?? 12_000));
      }
      if (req.headers['x-mock-status'] === '500' || meter === 'error500') {
        return sendJson(res, 500, { error: 'ElectroCo internal fault' });
      }

      if (payments.has(body.clientTxnId)) {
        return sendJson(res, 200, payments.get(body.clientTxnId));
      }

      const shouldFail =
        req.headers['x-mock-fail'] === 'true' ||
        env.MOCK_FAIL === 'true' ||
        meter.startsWith('fail');

      const record = shouldFail
        ? { paymentState: 'DECLINED', reasonCode: 'METER_SUSPENDED', reasonText: 'Meter account is suspended' }
        : { paymentState: 'SETTLED', confirmationCode: `EL2-${Date.now()}-${payments.size + 1}` };

      payments.set(body.clientTxnId, record);
      return sendJson(res, 200, record);
    }

    if (req.method === 'GET' && url.pathname.startsWith('/v2/charges/')) {
      const ref = decodeURIComponent(url.pathname.slice('/v2/charges/'.length));
      const record = payments.get(ref);
      if (!record) return sendJson(res, 404, { reasonCode: 'NOT_FOUND' });
      return sendJson(res, 200, record);
    }

    sendJson(res, 404, { error: 'Not found' });
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockServer('electroco-mock', 4001, createElectroCoHandler());
}
