export type SqlValue = string | number | null;

/** Sürücüye özgü (expo-sqlite, node:sqlite) en küçük arayüz. */
export interface RawDriver {
  exec(sql: string): Promise<void>;
  run(sql: string, params: SqlValue[]): Promise<{ lastId: number; changes: number }>;
  all<T>(sql: string, params: SqlValue[]): Promise<T[]>;
}

export interface Db {
  run(sql: string, params?: SqlValue[]): Promise<{ lastId: number; changes: number }>;
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T>(sql: string, params?: SqlValue[]): Promise<T | null>;
  /**
   * Atomik işlem. Geri çağrıya verilen `tx` kullanılmalıdır; dıştaki `db`
   * içeride kullanılırsa kuyruk kilitlenir. İç içe çağrılar aynı işleme katılır.
   */
  tx<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}
