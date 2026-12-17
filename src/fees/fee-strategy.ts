import { Decimal } from 'decimal.js';
import { BillerKind, FeeConfig } from './fee.config';

export type FeeStrategy = (amount: Decimal, config: FeeConfig) => Decimal;

const fixed: FeeStrategy = (_amount, config) => new Decimal(config.fixed);

const percentage: FeeStrategy = (amount, config) =>
  Decimal.max(
    amount.times(config.mobileRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    config.mobileMin,
  );

const tiered: FeeStrategy = (amount, config) =>
  new Decimal(
    amount.lte(config.internetThreshold)
      ? config.internetLow
      : config.internetHigh,
  );

export const feeStrategies: Record<BillerKind, FeeStrategy> = {
  electricity: fixed,
  water: fixed,
  mobile: percentage,
  internet: tiered,
};
