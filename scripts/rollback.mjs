import { rollback } from './deploy-local.mjs';

const ok = await rollback();
if (!ok) process.exitCode = 1;
