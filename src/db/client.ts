import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { seedCategories } from '@/services/categories';

import { createDb, type AppDb } from './createDb';
import { migrate } from './schema';
import type { Db, RawDriver } from './types';

export const DB_NAME = 'stok.db';

const listeners = new Set<() => void>();
let version = 0;
/** Ekranlardaki `useQuery`, her yazma işleminden sonra bununla yenilenir. */
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const getVersion = () => version;
export const notifyChange = () => {
  version++;
  listeners.forEach((listener) => listener());
};

export const expoDriver = (sqlite: SQLiteDatabase): RawDriver => ({
  exec: (sql) => sqlite.execAsync(sql),
  run: async (sql, params) => {
    const result = await sqlite.runAsync(sql, params);
    return { lastId: result.lastInsertRowId, changes: result.changes };
  },
  all: <T>(sql: string, params: (string | number | null)[]) => sqlite.getAllAsync<T>(sql, params),
});

let current: { db: AppDb; sqlite: SQLiteDatabase } | null = null;

let opening: Promise<Db> | null = null;

/** Ekran ve arka plan görevi aynı anda açsa da tek bağlantı kurulur. */
export function openAppDatabase(): Promise<Db> {
  opening ??= open().catch((error) => { opening = null; throw error; });
  return opening;
}
async function open(): Promise<Db> {
  const sqlite = await openDatabaseAsync(DB_NAME);
  await sqlite.execAsync('PRAGMA journal_mode = WAL').catch(() => undefined);
  const raw = expoDriver(sqlite);
  await migrate(raw);
  const db = createDb(raw, notifyChange);
  await db.tx(async (tx) => {
    const seeded = await tx.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', 'true')");
    if (seeded.changes) await seedCategories(tx);
  });
  current = { db, sqlite };
  return db;
}
/** Yedekleme / geri yükleme için ham bağlantı; iş sürerken başka sorgu ya da transaction çalışmaz. */
export const withSqlite = async <T>(job: (sqlite: SQLiteDatabase) => Promise<T>): Promise<T> => {
  if (!current) throw new Error('Veritabanı açık değil');
  const { db, sqlite } = current;
  return db.exclusive(() => job(sqlite));
};
export const getDb = (): Db => {
  if (!current) throw new Error('Veritabanı açık değil');
  return current.db;
};
