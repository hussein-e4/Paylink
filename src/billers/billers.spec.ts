import { createHmac } from 'node:crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { AquaCoAdapter } from './aquaco/aquaco.adapter';
import { BillerInputError } from './biller-adapter';
import { BillerAdapterFactory } from './biller-adapter.factory';
import { billerConfigFromEnv } from './biller.config';
import { ElectroCoAdapter } from './electroco/electroco.adapter';
import { TopUpNetAdapter } from './topupnet/topupnet.adapter';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

describe('Biller adapters and factory', () => {
  it('ElectroCoAdapter handles v2 JSON fields, piasters and HMAC-signed requests', async () => {
    const secret = 'test-electroco-secret';
    const srv = await startServer(async (req, res) => {
      const body = await readBody(req);
      const ts = req.headers['x-electroco-timestamp'];
      const sig = req.headers['x-electroco-signature'];
      if (typeof ts !== 'string') throw new Error('missing timestamp');
      const expected = createHmac('sha256', secret)
        .update(`${ts}.${req.method}.${req.url}.${body}`)
        .digest('hex');
      expect(sig).toBe(expected);

      if (req.method === 'GET' && req.url === '/v2/accounts/1001/balance') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ meterId: '1001', duePiasters: 35050, subscriberFullName: 'Sara' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v2/charges') {
        expect(JSON.parse(body)).toEqual({
          clientTxnId: 'ref-1',
          meterId: '1001',
          amountPiasters: 35050,
        });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ paymentState: 'SETTLED', confirmationCode: 'EL-99' }));
        return;
      }
      if (req.method === 'GET' && req.url === '/v2/charges/missing') {
        res.writeHead(404);
        res.end('{}');
      }
    });

    try {
      const adapter = new ElectroCoAdapter(srv.url, secret);
      const signal = AbortSignal.timeout(2000);
      expect(await adapter.inquire({ meterNumber: '1001' }, signal)).toEqual({
        amount: '350.50',
        customerName: 'Sara',
      });
      expect(
        await adapter.pay({ reference: 'ref-1', inputs: { meterNumber: '1001' }, amount: '350.50' }, signal),
      ).toEqual({ kind: 'confirmed', billerReference: 'EL-99' });
      expect(await adapter.query('missing', signal)).toEqual({ kind: 'not_found' });
    } finally {
      await srv.close();
    }
  });

  it('AquaCoAdapter sends SOAP XML and translates refusal codes', async () => {
    const srv = await startServer(async (req, res) => {
      const body = await readBody(req);
      const op = req.headers.soapaction;
      res.writeHead(200, { 'content-type': 'text/xml' });
      if (op === 'GetBill') {
        expect(body).toContain('<SubscriberNo>W-100</SubscriberNo>');
        res.end('<Envelope><Body><GetBillResult><Code>00</Code><DueAmount>200.00</DueAmount><SubscriberName>Nadia</SubscriberName></GetBillResult></Body></Envelope>');
        return;
      }
      if (op === 'PayBill') {
        expect(body).toContain('<Amount>250.00</Amount>');
        res.end('<Envelope><Body><PayBillResult><Code>51</Code></PayBillResult></Body></Envelope>');
        return;
      }
      res.end('<Envelope><Body><QueryTxnResult><Code>25</Code></QueryTxnResult></Body></Envelope>');
    });

    try {
      const adapter = new AquaCoAdapter(srv.url);
      const signal = AbortSignal.timeout(2000);
      expect(await adapter.inquire({ subscriberNumber: 'W-100' }, signal)).toEqual({
        amount: '200.00',
        customerName: 'Nadia',
      });
      expect(
        await adapter.pay({ reference: 'ref-2', inputs: { subscriberNumber: 'W-100' }, amount: '250.00' }, signal),
      ).toEqual({
        kind: 'refused',
        code: 'AQUACO-51',
        reason: 'Amount is higher than the water bill',
      });
      expect(await adapter.query('ref-2', signal)).toEqual({ kind: 'not_found' });
    } finally {
      await srv.close();
    }
  });

  it('TopUpNetAdapter handles accepted responses and parses async callbacks', async () => {
    const srv = await startServer(async (req, res) => {
      const body = JSON.parse(await readBody(req));
      expect(body.callbackUrl).toBe('http://paylink/billers/TOPUPNET/callback');
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'accepted' }));
    });

    try {
      const adapter = new TopUpNetAdapter(srv.url, 'http://paylink/billers/TOPUPNET/callback');
      const signal = AbortSignal.timeout(2000);
      expect(await adapter.inquire({ phoneNumber: '01000000000' })).toEqual({ amount: null });
      expect(
        await adapter.pay({ reference: 'ref-3', inputs: { phoneNumber: '01000000000' }, amount: '50.00' }, signal),
      ).toEqual({ kind: 'pending' });
      expect(
        adapter.parseCallback({
          eventId: 'evt-1',
          reference: 'ref-3',
          status: 'success',
          transactionId: 'TU-7',
        }),
      ).toEqual({
        eventId: 'evt-1',
        reference: 'ref-3',
        outcome: { kind: 'confirmed', billerReference: 'TU-7' },
      });
    } finally {
      await srv.close();
    }
  });

  it('BillerAdapterFactory returns the right adapter and rejects unknown billers', () => {
    const factory = new BillerAdapterFactory(billerConfigFromEnv({}));
    expect(factory.supports('ELECTROCO')).toBe(true);
    expect(factory.get('ELECTROCO')).toBeInstanceOf(ElectroCoAdapter);
    expect(factory.get('AQUACO')).toBeInstanceOf(AquaCoAdapter);
    expect(factory.get('TOPUPNET')).toBeInstanceOf(TopUpNetAdapter);
    expect(() => factory.get('UNKNOWN')).toThrow('No integration for biller UNKNOWN');
  });

  it('requires biller input fields', async () => {
    const adapter = new ElectroCoAdapter('http://127.0.0.1:1');
    await expect(adapter.inquire({}, AbortSignal.timeout(1000))).rejects.toThrow(BillerInputError);
  });
});
