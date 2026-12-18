jest.mock('@nestjs/common', () => ({
  Injectable: () => () => undefined,
  BadRequestException: class BadRequestException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
}));

import { OpsReportsService } from './ops-reports.service';

describe('OpsReportsService (Step 6)', () => {
  it('calculates 40% agent commission by default', () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://paylink:paylink_secret@localhost:5432/paylink_db';
    try {
      const service = new OpsReportsService();
      const res = service.calculateAgentCommission({ amount: '100' });
      expect(res.rate).toBe(0.4);
      expect(res.commission).toBe('40.00');
    } finally {
      if (prev === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prev;
      }
    }
  });
});
