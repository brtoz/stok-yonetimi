import { migrate, SCHEMA_OBJECTS, SCHEMA_VERSION } from '@/db/schema';
import type { RawDriver } from '@/db/types';
import type { Settings } from '@/services/settings';

import { AppError } from './errors';

const MAGIC = 'SQLite format 3\0';
const CORE_TABLES = ['settings', 'categories', 'products', 'product_barcodes', 'stock_movements', 'sales', 'sale_items', 'purchases'];

const corrupt = () => new AppError('Yedekteki veritabanı bozuk. Mevcut verileriniz değiştirilmedi.', 'invalid_backup');

/** Dosyanın SQLite olduğunu doğrular ve bellekte açılabilecek kopyasını döner. */
export function toMemoryImage(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 512 || String.fromCharCode(...bytes.subarray(0, 16)) !== MAGIC) {
    throw new AppError('Yedekteki dosya bir veritabanı değil.', 'invalid_backup');
  }
  const copy = bytes.slice();
  // Asıl veritabanı WAL kipindedir; sqlite3_deserialize bu işaretle açılmayı reddeder (bkz. sqlite.org/c3ref/deserialize.html).
  copy[18] = 1;
  copy[19] = 1;
  return copy;
}

/** Bellekte açılmış yedeği denetler ve güncel şemaya yükseltir. Canlı veriye dokunmaz. */
export async function validateBackup(raw: RawDriver): Promise<void> {
  let tables: Set<string>;
  let version: number;
  try {
    const result = await raw.all<{ integrity_check: string }>('PRAGMA integrity_check', []);
    if (result.length !== 1 || result[0].integrity_check !== 'ok') throw corrupt();
    [{ user_version: version }] = await raw.all<{ user_version: number }>('PRAGMA user_version', []);
    const rows = await raw.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'", []);
    tables = new Set(rows.map((r) => r.name));
  } catch {
    throw corrupt();
  }
  if (version > SCHEMA_VERSION) {
    throw new AppError('Yedek, uygulamanın daha yeni bir sürümüyle alınmış. Önce uygulamayı güncelleyin.', 'newer_backup');
  }
  if (version < 1 || CORE_TABLES.some((t) => !tables.has(t))) throw new AppError('Bu dosya bir Stok Yönetimi yedeği değil.', 'invalid_backup');
  await migrate(raw).catch(() => { throw corrupt(); });
  // Yükseltme bittikten sonra bütün tablo ve görünümler bulunmalı; eksik biri ancak ekran açılınca fark edilirdi.
  const present = new Set((await raw.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table','view')", [])).map((r) => r.name));
  if (SCHEMA_OBJECTS.some((name) => !present.has(name))) throw corrupt();
}

/**
 * Bu telefonun Google oturumunu, Drive durumunu ve bildirim iznini anlatan ayarlar. Yedekten alınmazlar:
 * başka telefona yüklenen yedek, orada verilmemiş bir izni ya da açılmamış bir oturumu varmış gibi göstermemelidir.
 */
export const DEVICE_SETTINGS: (keyof Settings)[] = ['notificationsEnabled', 'driveAuto', 'driveLastAt', 'driveLastError'];
const deviceKeys = DEVICE_SETTINGS.map((k) => `'${k}'`).join(',');
export const DEVICE_SETTINGS_SQL = `SELECT key, value FROM settings WHERE key IN (${deviceKeys})`;

/** Yedekteki telefona özgü ayarların yerine canlı veritabanındakileri koyar; canlıda yoksa varsayılan geçerli olur. */
export async function keepDeviceSettings(backup: Pick<RawDriver, 'run'>, live: { key: string; value: string }[]): Promise<void> {
  await backup.run(`DELETE FROM settings WHERE key IN (${deviceKeys})`, []);
  for (const { key, value } of live) await backup.run('INSERT INTO settings (key, value) VALUES (?, ?)', [key, value]);
}

/** Yedekteki ya da veritabanındaki görsel adı; klasör dışına çıkabilecek adlar reddedilir. */
export const isImageName = (name: string): boolean => /^[\w-][\w.-]*$/.test(name);
