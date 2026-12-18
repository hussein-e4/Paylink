import { execFileSync } from 'node:child_process';

function run(cmd, args, ignoreError = false) {
  try {
    execFileSync(cmd, args, { stdio: 'inherit' });
    return true;
  } catch (err) {
    if (ignoreError) return false;
    throw err;
  }
}

export async function waitForHealth(url, attempts = 20, delayMs = 3000) {
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Wait for container startup
    }
    console.log(`[deploy] waiting for ${url} (${i}/${attempts})...`);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

export async function rollback() {
  console.log('[rollback] restoring previous PayLink images...');
  const hasPrev = run('docker', ['image', 'inspect', 'paylink-app:previous'], true);
  if (!hasPrev) {
    console.error('[rollback] no paylink-app:previous image found to roll back to.');
    return false;
  }
  run('docker', ['tag', 'paylink-app:previous', 'paylink-app:latest']);
  if (run('docker', ['image', 'inspect', 'paylink-worker:previous'], true)) {
    run('docker', ['tag', 'paylink-worker:previous', 'paylink-worker:latest']);
  }
  run('docker', ['compose', 'up', '-d', '--no-build', 'app', 'worker']);
  const ok = await waitForHealth(process.env.HEALTH_URL ?? 'http://localhost:3000/health', 15, 2000);
  console.log(ok ? '[rollback] previous version is healthy.' : '[rollback] health check failed after rollback.');
  return ok;
}

async function main() {
  // Snapshot currently running images so a failed release can roll back immediately.
  if (run('docker', ['image', 'inspect', 'paylink-app:latest'], true)) {
    run('docker', ['tag', 'paylink-app:latest', 'paylink-app:previous']);
  }
  if (run('docker', ['image', 'inspect', 'paylink-worker:latest'], true)) {
    run('docker', ['tag', 'paylink-worker:latest', 'paylink-worker:previous']);
  }

  run('docker', ['compose', 'up', '--build', '-d']);

  const healthUrl = process.env.HEALTH_URL ?? 'http://localhost:3000/health';
  const swaggerUrl = process.env.SWAGGER_URL ?? 'http://localhost:3000/api-json';
  const healthy = (await waitForHealth(healthUrl)) && (await waitForHealth(swaggerUrl, 5, 1000));

  if (!healthy) {
    console.error('[deploy] health check failed! Triggering rollback...');
    await rollback();
    process.exitCode = 1;
    return;
  }

  console.log('[deploy] PayLink local stack is deployed and healthy.');
}

if (process.argv[1]?.endsWith('deploy-local.mjs')) {
  main().catch(async (err) => {
    console.error(err);
    await rollback();
    process.exitCode = 1;
  });
}
