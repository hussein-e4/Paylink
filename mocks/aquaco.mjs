import { pathToFileURL } from 'node:url';
import { delay, readBody, sendXml, startMockServer } from './server.mjs';

const txns = new Map();
const bills = new Map([
  ['W-100', { due: '200.00', name: 'Nadia Mansour' }],
  ['W-200', { due: '450.00', name: 'Khaled Adel' }],
  ['closed', { due: '0.00', name: 'Closed Account', closed: true }],
]);

const xmlTag = (xml, name) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? m[1].trim() : '';
};

const envelope = (op, fields) => {
  const inner = Object.entries(fields)
    .map(([k, v]) => `<${k}>${v}</${k}>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Envelope><Body><${op}Result>${inner}</${op}Result></Body></Envelope>`;
};

export function createAquaCoHandler(env = process.env) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendXml(res, 200, '<Health>ok</Health>');
    }

    if (req.method === 'POST' && url.pathname === '/aquaco/service') {
      const waitMs = Number(req.headers['x-mock-delay-ms'] ?? env.MOCK_DELAY_MS ?? 2200);
      await delay(waitMs);
      const xml = await readBody(req);
      const op = String(req.headers.soapaction ?? '');

      if (op === 'GetBill') {
        const sub = xmlTag(xml, 'SubscriberNo');
        if (sub === 'unknown') return sendXml(res, 200, envelope('GetBill', { Code: '14' }));
        if (sub === 'closed') return sendXml(res, 200, envelope('GetBill', { Code: '57' }));
        const b = bills.get(sub) ?? { due: '200.00', name: `Subscriber ${sub}` };
        return sendXml(res, 200, envelope('GetBill', {
          Code: '00',
          DueAmount: b.due,
          SubscriberName: b.name,
        }));
      }

      if (op === 'PayBill') {
        const sub = xmlTag(xml, 'SubscriberNo');
        const amount = Number(xmlTag(xml, 'Amount'));
        const ref = xmlTag(xml, 'TxnRef');

        if (txns.has(ref)) {
          return sendXml(res, 200, envelope('PayBill', txns.get(ref)));
        }

        let result;
        if (sub === 'unknown') {
          result = { Code: '14' };
        } else if (sub === 'closed') {
          result = { Code: '57' };
        } else if (sub.startsWith('fail') || env.MOCK_FAIL === 'true') {
          result = { Code: '91' };
        } else {
          const bill = bills.get(sub) ?? { due: '200.00' };
          if (amount > Number(bill.due)) {
            result = { Code: '51' };
          } else {
            result = { Code: '00', ConfirmationId: `AQ-${Date.now()}-${txns.size + 1}` };
          }
        }
        txns.set(ref, result);
        return sendXml(res, 200, envelope('PayBill', result));
      }

      if (op === 'QueryTxn') {
        const ref = xmlTag(xml, 'TxnRef');
        const result = txns.get(ref) ?? { Code: '25' };
        return sendXml(res, 200, envelope('QueryTxn', result));
      }
    }

    sendXml(res, 404, '<Error>Not found</Error>');
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startMockServer('aquaco-mock', 4002, createAquaCoHandler());
}
