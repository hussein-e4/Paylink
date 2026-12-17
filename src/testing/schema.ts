import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Every migration file, in order, joined into one script (test helper). */
export function schemaSql(): string {
  const dir = join(__dirname, '..', '..', 'migrations');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n');
}

/** Seed SQL for the three billers (test helper). */
export function seedSql(): string {
  return readFileSync(join(__dirname, '..', '..', 'scripts', 'seed.sql'), 'utf8');
}
