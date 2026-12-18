jest.mock('@nestjs/common', () => ({
  Injectable: () => () => undefined,
  BadRequestException: class BadRequestException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
}));

import { AdminOpsService } from './admin-ops.service';

describe('AdminOpsService (Step 6)', () => {
  it('updates runtime settings without restart', async () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://paylink:paylink_secret@localhost:5432/paylink_db';
    try {
      const service = new AdminOpsService();
      const res = await service.updateSetting({ key: 'AGENT_COMMISSION_RATE', value: '0.4' });
      expect(res.appliedWithoutRestart).toBe(true);
      const all = await service.listSettings();
      expect(all.AGENT_COMMISSION_RATE).toBe('0.4');
    } finally {
      if (prev === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prev;
      }
    }
  });
});
