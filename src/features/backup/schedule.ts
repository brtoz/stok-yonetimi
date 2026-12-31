import type { Db } from '@/db/types';
import { DEVICE_SETTINGS } from '@/lib/backupCheck';
import type { Settings } from '@/services/settings';

const HOUR = 3_600_000;
/** Bir önceki günden biraz erken açılan uygulama da o günün yedeğini alabilsin diye 24 saatten kısadır. */
const INTERVAL = 20 * HOUR;

/** Bu telefona ait durum. Yedekle taşınmasın diye veritabanında değil ayrı dosyada durur. */
export interface DriveState {
  deviceId: string;
  /** Son başarılı yedeğin kimliği ve o andaki veri özeti */
  lastId: string | null;
  fingerprint: string | null;
  failures: number;
  nextTryAt: number;
}

export const isDue = (settings: Pick<Settings, 'driveAuto' | 'driveLastAt'>, state: Pick<DriveState, 'nextTryAt'>, now: number): boolean => {
  if (!settings.driveAuto) return false;
  // Telefonun saati geri alındıysa gelecekte kalmış zamanlar yedeklemeyi durdurmaz.
  const waiting = state.nextTryAt > now && state.nextTryAt - now <= 24 * HOUR;
  const last = settings.driveLastAt;
  return !waiting && (last === null || last > now || now - last >= INTERVAL);
};

/** Art arda hatada 1, 2, 4 … en çok 24 saat beklenir. */
export const nextTry = (failures: number, now: number): number => now + Math.min(24, 2 ** (failures - 1)) * HOUR;

/** Yedeklenecek verinin özeti; bildirimler ve bu telefona özgü ayarlar sayılmaz. Görsel adları benzersiz olduğundan yeni fotoğraf da özeti değiştirir. */
export async function dataFingerprint(db: Db, digest: (text: string) => Promise<string>): Promise<string> {
  // WITHOUT ROWID tabloları (şube stoku, hareket–parti bağı) her zaman bir stok hareketiyle birlikte değişir.
  const tables = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> 'notifications' AND sql NOT LIKE '%WITHOUT ROWID%' ORDER BY name");
  const skipped = DEVICE_SETTINGS.map((k) => `'${k}'`).join(',');
  let hash = '';
  for (const { name } of tables) {
    const where = name === 'settings' ? `AND key NOT IN (${skipped})` : '';
    let last = -1;
    for (;;) {
      const rows = await db.all<{ _row: number }>(`SELECT rowid AS _row, * FROM "${name}" WHERE rowid > ? ${where} ORDER BY rowid LIMIT 500`, [last]);
      if (!rows.length) break;
      hash = await digest(`${hash}${name}${JSON.stringify(rows)}`);
      last = rows[rows.length - 1]._row;
    }
  }
  return hash;
}
