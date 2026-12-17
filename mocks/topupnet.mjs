import { pathToFileURL } from 'node:url';
import { readBody, sendJson, startMockServer } from './server.mjs';

const topups = new Map();

export function createTopUpNetHandler(env = process.env) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, { status: 'ok' });
    }

    if (req.method === 'POST' && url.pathname === '/api/topups') {
      const body = JSON.parse(await readBody(req) || '{}');
      const { reference, msisdn, callbackUrl } = body;

      if (!topups.has(reference)) {
        topups.set(reference, { status: 'pending' });
        const shouldFail =
          req.headers['x-mock-fail'] === 'true' ||
          env.MOCK_FAIL === 'true' ||
          String(msisdn ?? '').startsWith('fail');

        const skipCallback = String(msisdn ?? '') === 'nocallback';
        const cbDelay = Number(req.headers['x-mock-callback-ms'] ?? env.MOCK_CALLBACK_DELAY_MS ?? 1500);

        if (!skipCallback && callbackUrl) {
          setTimeout(async () => {
            const final = shouldFail
              ? { status: 'failed', errorCode: 'INVALID_MSISDN', reason: 'Mobile number is barred' }
              : { status: 'success', transactionId: `TU-${Date.now()}-${topups.size}` };
            topups.set(reference, final);
            try {
              await fetch(callbackUrl, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  eventId: `evt-${reference}`,
                  reference,
                  ...final,
                }),
              });
            } catch (err) {
              console.error(`[topupnet-mock] callback failed for ${reference}: ${err.message}`);
            }
          }, cbDelay).unref();
        }
      }

      return sendJson(res, 202, { status: 'accepted' });
    }

    if (req.method === 'GET' && url.pathname.startsWith('/api/topups/')) {
      const ref = decodeURIComponent(url.pathname.slice('/api/topups/'.length));
      const record = topups.get(ref);
      if (!record) return sendJson(res, 404, { error: 'Not found' });
      return sendJson(res, 200, record);
    }

    sendJson(res, 404, { error: 'Not found' });
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockServer('topupnet-mock', 4003, createTopUpNetHandler());
}
