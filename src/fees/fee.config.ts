export type BillerKind = 'electricity' | 'water' | 'mobile' | 'internet';

export interface FeeConfig {
  fixed: string;
  mobileRate: string;
  mobileMin: string;
  internetThreshold: string;
  internetLow: string;
  internetHigh: string;
  promotion?: { kind: BillerKind; start: Date; end: Date };
}

export const feeConfig: FeeConfig = {
  fixed: '2.50',
  mobileRate: '0.015',
  mobileMin: '1',
  internetThreshold: '200',
  internetLow: '2',
  internetHigh: '4',
};
