import { Decimal } from 'decimal.js';
import { RejectedError } from './errors';

const AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

/** Parses a positive EGP decimal string (at most 2 decimal places). */
export function parsePositiveAmount(value: unknown): Decimal {
  if (typeof value !== 'string' || !AMOUNT_PATTERN.test(value)) {
    throw new RejectedError('Amount must be a positive decimal with at most 2 decimal places');
  }
  const amount = new Decimal(value);
  if (amount.lte(0)) throw new RejectedError('Amount must be greater than zero');
  return amount;
}
