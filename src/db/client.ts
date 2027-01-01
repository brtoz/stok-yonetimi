import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';

import { AppError, isDiskFull } from '@/lib/errors';
import { seedCategories } from '@/services/categories';

import { createDb, type AppDb } from './createDb';
import { DB_NAME, dropUpgradeCopy, finishReplacement, keepUpgradeCopy } from './files';
import { migrate, SCHEMA_VERSION } from './schema';
import type { Db, RawDriver } from './types';

const native = Platform.OS !== 'web';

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
  if (native) await finishReplacement();
  const sqlite = await openDatabaseAsync(DB_NAME);
  try {
    await sqlite.execAsync('PRAGMA journal_mode = WAL').catch(() => undefined);
    const raw = expoDriver(sqlite);
    const [{ user_version: version }] = await raw.all<{ user_version: number }>('PRAGMA user_version', []);
    if (version > SCHEMA_VERSION) throw new AppError('Kayıtlar uygulamanın daha yeni bir sürümüyle oluşturulmuş. Uygulamayı güncelleyin.', 'newer_db');
    if (native && version > 0 && version < SCHEMA_VERSION) {
      await keepUpgradeCopy(() => sqlite.serializeAsync()).catch((error) => {
        // Yükseltme tek işlemdir ve hata olursa geri alınır; kopya ek önlemdir. Yer yoksa yükseltme de sığmaz.
        if (isDiskFull(error)) throw error;
        console.warn('Yükseltme öncesi kopya alınamadı', error);
      });
    }
    await migrate(raw);
    const db = createDb(raw, notifyChange);
    await db.tx(async (tx) => {
      const seeded = await tx.run("INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', 'true')");
      if (seeded.changes) await seedCategories(tx);
    });
    if (native) dropUpgradeCopy();
    current = { db, sqlite };
    return db;
  } catch (error) {
    // Açık kalan bağlantı, kurtarma sırasında taşınan dosyaya yazabilirdi.
    await sqlite.closeAsync().catch(() => undefined);
    throw error;
  }
}
/** Açılamayan veritabanının dosyasını `job` ile değiştirip yeniden açar; o sırada arka plan görevi dosyayı açamaz. */
export async function repairDatabase(job: () => Promise<void>): Promise<Db> {
  await opening?.catch(() => undefined);
  if (current) throw new AppError('Kayıtlar artık açılabiliyor. “Tekrar dene”ye dokunun.');
  opening = job().then(open).catch((error) => { opening = null; throw error; });
  return opening;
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
