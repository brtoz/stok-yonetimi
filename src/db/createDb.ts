import type { Db, RawDriver, SqlValue } from './types';

/**
 * Tek bağlantı üzerindeki bütün erişimi sıraya koyar. Böylece bir transaction
 * sürerken başka bir ekranın sorgusu o transaction'ın içine karışamaz.
 */
export function createDb(raw: RawDriver, onWrite: () => void = () => {}): Db {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job, job);
    tail = result.catch(() => undefined);
    return result;
  };

  const inner: Db = {
    run: (sql, params = []) => raw.run(sql, params),
    all: <T>(sql: string, params: SqlValue[] = []) => raw.all<T>(sql, params),
    get: async <T>(sql: string, params: SqlValue[] = []) => (await raw.all<T>(sql, params))[0] ?? null,
    tx: (fn) => fn(inner),
  };

  return {
    run: async (sql, params = []) => {
      const result = await enqueue(() => inner.run(sql, params));
      onWrite();
      return result;
    },
    all: (sql, params = []) => enqueue(() => inner.all(sql, params)),
    get: (sql, params = []) => enqueue(() => inner.get(sql, params)),
    tx: async (fn) => {
      const result = await enqueue(async () => {
        await raw.exec('BEGIN IMMEDIATE');
        try {
          const value = await fn(inner);
          await raw.exec('COMMIT');
          return value;
        } catch (error) {
          await raw.exec('ROLLBACK').catch(() => undefined);
          throw error;
        }
      });
      onWrite();
      return result;
    },
  };
}
