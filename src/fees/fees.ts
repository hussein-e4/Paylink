import { Decimal } from 'decimal.js';
import { BillerKind, FeeConfig } from './fee.config';
import { feeStrategies } from './fee-strategy';

export function calculateFee(
  kind: BillerKind,
  amount: string,
  config: FeeConfig,
  now: Date,
): Decimal {
  const promo = config.promotion;
  if (promo && promo.kind === kind && now >= promo.start && now <= promo.end) {
    return new Decimal(0);
  }
  return feeStrategies[kind](new Decimal(amount), config);
}
