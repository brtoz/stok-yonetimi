import type { Db } from '@/db/types';
import { readSummary } from '@/lib/backupCheck';

import type { Settings } from './settings';

const DAY = 864e5;
/** Hiç yedek alınmamışken: ürün + hareket sayısı bundan azsa kullanıcı uygulamayı daha deniyordur. */
const MIN_RECORDS = 20;
/** Yalnızca kullanıcının çözebileceği Drive hataları hemen bildirilir; bağlantı hatası kendiliğinden düzelebilir. */
const NEEDS_USER = ['drive_auth', 'drive_quota', 'drive_setup'];
const DRIVE_GRACE = 2 * DAY;

export interface BackupState {
  /** Gösterilecek uyarı; yoksa null */
  alert: { kind: 'drive' | 'old'; title: string; subtitle: string } | null;
  /** Son yedekten bu yana geçen tam hatırlatma süresi sayısı; her birinde yeniden bildirilir */
  period: number;
  /** Yedek alınmazsa sıradaki hatırlatma anı */
  next: { at: number; text: string } | null;
}

export async function getBackupState(db: Db, settings: Settings, now: number = Date.now()): Promise<BackupState> {
  const data = await readSummary(db);
  if (!data.records) return { alert: null, period: 0, next: null };

  // Telefonun saati geri alındıysa gelecekte kalan yedek şimdi alınmış sayılır.
  const times = [settings.fileBackupAt, settings.driveLastAt].flatMap((t) => (t === null ? [] : [Math.min(t, now)]));
  const lastAt = times.length ? Math.max(...times) : null;
  // Son yedekten sonra kayıt girilmediyse yedek hâlâ tamdır.
  const unsaved = lastAt === null ? data.records >= MIN_RECORDS : (data.lastRecordAt ?? 0) > lastAt;
  const base = Math.max(lastAt ?? data.firstRecordAt ?? now, Math.min(settings.lastRestoreAt ?? 0, now));
  const interval = settings.backupReminderDays * DAY;
  const waiting = interval > 0 && unsaved;
  const period = waiting ? Math.max(0, Math.floor((now - base) / interval)) : 0;

  const error = settings.driveAuto ? settings.driveLastError : null;
  const driveFails = !!error && (NEEDS_USER.includes(settings.driveLastErrorCode ?? '') || settings.driveLastAt === null || now - settings.driveLastAt > DRIVE_GRACE);
  const days = lastAt === null ? null : Math.floor((now - lastAt) / DAY);
  const alert: BackupState['alert'] = driveFails ? {
    kind: 'drive', title: 'Drive yedeği alınamıyor',
    subtitle: settings.driveLastErrorCode === 'drive_auth' ? 'Google hesabınızı yeniden bağlayın.' : error,
  } : period > 0 ? {
    kind: 'old',
    title: days === null ? 'Kayıtlarınızın yedeği yok' : `Son yedek ${days} gün önce`,
    subtitle: days === null ? 'Telefon bozulursa kayıtlarınız geri gelmez. Yedek alın.' : 'Yeni kayıtlar yedekte değil. Yedek alın.',
  } : null;
  return {
    alert, period,
    next: waiting ? {
      at: base + (period + 1) * interval,
      text: lastAt === null ? 'Kayıtlarınızın yedeği yok. Telefon bozulursa geri gelmez.' : 'Son yedekten sonra girdiğiniz kayıtlar yedekte değil.',
    } : null,
  };
}
