import { calculateFee } from './fees';
import { feeConfig } from './fee.config';

const at = new Date('2026-12-18T12:00:00Z');
const fee = (kind: Parameters<typeof calculateFee>[0], amount: string) =>
  calculateFee(kind, amount, feeConfig, at).toFixed(2);

describe('calculateFee', () => {
  it.each(['electricity', 'water'] as const)('charges 2.50 for %s', (kind) => {
    expect(fee(kind, '350.00')).toBe('2.50');
  });

  it.each([
    ['10.00', '1.00'],
    ['100.00', '1.50'],
    ['101.00', '1.52'], // 1.515 rounds half up
  ])('mobile %s costs %s', (amount, expected) => {
    expect(fee('mobile', amount)).toBe(expected);
  });

  it.each([
    ['200.00', '2.00'],
    ['200.01', '4.00'],
  ])('internet %s costs %s', (amount, expected) => {
    expect(fee('internet', amount)).toBe(expected);
  });

  it('is free only for the promoted biller during the period', () => {
    const config = {
      ...feeConfig,
      promotion: { kind: 'water' as const, start: at, end: at },
    };
    expect(calculateFee('water', '50', config, at).toFixed(2)).toBe('0.00');
    expect(calculateFee('electricity', '50', config, at).toFixed(2)).toBe('2.50');
    const later = new Date(at.getTime() + 1);
    expect(calculateFee('water', '50', config, later).toFixed(2)).toBe('2.50');
  });
});
