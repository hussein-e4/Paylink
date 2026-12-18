jest.mock('@nestjs/common', () => ({
  Injectable: () => () => undefined,
  BadRequestException: class BadRequestException extends Error {},
  NotFoundException: class NotFoundException extends Error {},
}));

import { AccountsService } from './accounts.service';

describe('AccountsService (Step 6)', () => {
  it('exposes register, upgrade, topup, and statement methods', () => {
    const prev = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://paylink:paylink_secret@localhost:5432/paylink_db';
    try {
      const service = new AccountsService();
      expect(typeof service.register).toBe('function');
      expect(typeof service.upgrade).toBe('function');
      expect(typeof service.topup).toBe('function');
      expect(typeof service.statement).toBe('function');
    } finally {
      if (prev === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prev;
      }
    }
  });
});
