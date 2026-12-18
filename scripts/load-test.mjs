/**
 * Sustained throughput benchmark against the running PayLink stack and mock billers.
 * Usage:
 *   BASE_URL=http://localhost:3000 DURATION_SEC=60 TARGET_RPS=100 node scripts/load-test.mjs
 */
const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
const durationSec = Number(process.env.DURATION_SEC ?? 60);
const targetRps = Number(process.env.TARGET_RPS ?? 100);
const concurrency = Number(process.env.CONCURRENCY ?? 25);

async function json(path, init) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${path}: ${JSON.stringify(body)}`);
  return body;
}

async function main() {
  const billers = await json('/billers');
  const electro = billers.find((b) => b.billerCode === 'ELECTROCO');
  if (!electro) throw new Error('ELECTROCO service not seeded');

  // Create one verified pool of accounts so daily/velocity rules do not block the benchmark.
  const accounts = [];
  for (let i = 0; i < concurrency; i++) {
    const acct = await json('/accounts', {
      method: 'POST',
      body: JSON.stringify({ loginIdentifier: `load-${Date.now()}-${i}@paylink.eg` }),
    });
    await json(`/accounts/${acct.accountId}/verify`, { method: 'PATCH' });
    await json(`/wallets/${acct.walletId}/topup`, {
      method: 'POST',
      body: JSON.stringify({ amount: '29000.00', fundingMethod: 'card' }),
    });
    accounts.push(acct);
  }

  let ok = 0;
  let failed = 0;
  const latencies = [];
  const start = Date.now();
  const end = start + durationSec * 1000;
  const intervalMs = 1000 / targetRps;
  let seq = 0;

  async function worker(workerIdx) {
    let acctIdx = workerIdx;
    while (Date.now() < end) {
      const id = ++seq;
      const acct = accounts[acctIdx % accounts.length];
      acctIdx += concurrency;
      const t0 = performance.now();
      try {
        await json('/payments', {
          method: 'POST',
          headers: { 'Idempotency-Key': `load-${start}-${id}` },
          body: JSON.stringify({
            initiatorAccountId: acct.accountId,
            payerWalletId: acct.walletId,
            billerServiceId: electro.serviceId,
            serviceInputs: { meterNumber: '1001' },
            amount: '5.00',
          }),
        });
        ok++;
      } catch {
        failed++;
      }
      latencies.push(performance.now() - t0);
      const expected = start + id * intervalMs;
      const wait = expected - Date.now();
      if (wait > 1) await new Promise((r) => setTimeout(r, wait));
    }
  }

  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const elapsedSec = (Date.now() - start) / 1000;
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;

  console.log(
    JSON.stringify(
      {
        durationSec: Number(elapsedSec.toFixed(2)),
        totalRequests: ok + failed,
        succeeded: ok,
        failed,
        achievedRps: Number((ok / elapsedSec).toFixed(2)),
        p95LatencyMs: Number(p95.toFixed(2)),
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
