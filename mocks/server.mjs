import { createServer } from 'node:http';

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function sendJson(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

export function sendXml(res, status, xml) {
  res.writeHead(status, { 'content-type': 'text/xml; charset=utf-8' });
  res.end(xml);
}

export function delay(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export function startMockServer(name, defaultPort, handler) {
  const port = Number(process.env.PORT ?? defaultPort);
  const server = createServer(async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });
  server.listen(port, () => {
    console.log(`[${name}] listening on port ${port}`);
  });
  return server;
}
