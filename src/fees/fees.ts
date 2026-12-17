import { Decimal } from 'decimal.js';
import { BillerKind, FeeConfig } from './fee.config';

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
  if (kind === 'mobile') {
    const percent = new Decimal(amount)
      .times(config.mobileRate)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return Decimal.max(percent, config.mobileMin);
  }
  if (kind === 'internet') {
    return new Decimal(
      new Decimal(amount).lte(config.internetThreshold)
        ? config.internetLow
        : config.internetHigh,
    );
  }
  return new Decimal(config.fixed);
}
