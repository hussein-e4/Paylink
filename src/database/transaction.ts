import { Pool } from 'pg';
import type { Query, Transaction } from '../wallet/wallet.service';

/** Runs the work on one connection, committing on success and rolling back on error. */
export function pgTransaction(pool: Pool): Transaction {
  return async <T>(work: (q: Query) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client as unknown as Query);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
}
