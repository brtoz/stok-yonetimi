import type { Db } from '@/db/types';

export interface Settings {
  businessName: string;
  /** Satış anında kaydedilen maliyet hangi yöntemle bulunur? Yalnızca sonraki satışları etkiler. */
  costMethod: 'average' | 'fifo';
  /** Kâr KDV dahil tutarlarla mı, KDV ayrıştırılarak mı gösterilir? */
  profitVat: 'included' | 'excluded';
  /** Alış formunda fiyatlar son olarak nasıl girildi? Kayıtlar her zaman KDV dahildir. */
  purchaseVat: 'included' | 'excluded';
  allowNegativeStock: boolean;
  defaultVatRate: number;
  /** Satış, alış, sayım ve stok düzeltmelerinin yazıldığı şube */
  activeBranchId: number;
  /** Üründe özel süre yoksa SKT uyarısı kaç gün önce başlar */
  expiryAlertDays: number;
  /** Bildirim gönderilsin mi (tür seçimleri aşağıda) */
  notificationsEnabled: boolean;
  notifyCritical: boolean;
  notifyOut: boolean;
  notifyExpirySoon: boolean;
  notifyExpiryToday: boolean;
  notifyDayEnd: boolean;
  notifyPos: boolean;
  notifyPrice: boolean;
  notifyBackup: boolean;
  /** Veresiye müşterisinin ödeme sözü geçince */
  notifyPromise: boolean;
  /** 'SS:DD' — SKT, POS, yedek ve ödeme sözü bildirimlerinin saati */
  notifyTime: string;
  /** 'SS:DD' — gün sonu hatırlatması */
  dayEndTime: string;
  /** Google Drive'a günlük otomatik yedek */
  driveAuto: boolean;
  driveWifiOnly: boolean;
  /** Drive'da tutulacak yedek sayısı */
  driveKeep: number;
  /** Son Drive yedeğinin hazırlanmaya başladığı an; yükleme sürerken girilen kayıt bu yedekte yoktur */
  driveLastAt: number | null;
  driveLastError: string | null;
  driveLastErrorCode: string | null;
  /** Son dosya yedeğinin hazırlandığı an; paylaşılan uygulamada saklanıp saklanmadığı bilinemez */
  fileBackupAt: number | null;
  /** Son yedek bundan eskiyse hatırlatılır; 0: kapalı */
  backupReminderDays: number;
  /** Bu telefona son geri yükleme; kayıtlar o anda bir yedekte bulunduğu için hatırlatma buradan sayılır */
  lastRestoreAt: number | null;
  /** Yarım kalan işlerin ait olduğu veritabanı; her geri yüklemede değişir, önceki taslaklar geçersiz kalır */
  draftScope: string;
  /** Excel'den ürün aktarımında son kullanılan sütun seçimleri, en yenisi başta */
  productImports: SavedImport[];
}
export interface SavedImport {
  /** Dosyanın başlık satırından hesaplanır */
  signature: string;
  /** Alan -> sütun sırası */
  columns: Record<string, number | number[]>;
  purchaseVat: 'included' | 'excluded';
  saleVat: 'included' | 'excluded';
  /** Dosyadaki birim yazımı -> uygulamadaki birim */
  units: Record<string, string>;
}
export const DEFAULT_SETTINGS: Settings = {
  businessName: '',
  costMethod: 'average',
  profitVat: 'included',
  purchaseVat: 'included',
  allowNegativeStock: false,
  defaultVatRate: 2000,
  activeBranchId: 1,
  expiryAlertDays: 14,
  notificationsEnabled: false,
  notifyCritical: true,
  notifyOut: true,
  notifyExpirySoon: true,
  notifyExpiryToday: true,
  notifyDayEnd: true,
  notifyPos: true,
  notifyPrice: false,
  notifyBackup: true,
  notifyPromise: true,
  notifyTime: '09:00',
  dayEndTime: '21:00',
  driveAuto: false,
  driveWifiOnly: true,
  driveKeep: 7,
  driveLastAt: null,
  driveLastError: null,
  driveLastErrorCode: null,
  fileBackupAt: null,
  backupReminderDays: 7,
  lastRestoreAt: null,
  draftScope: '',
  productImports: [],
};

export async function getSettings(db: Db): Promise<Settings> {
  const rows = await db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function updateSettings(db: Db, patch: Partial<Settings>): Promise<void> {
  await db.tx(async (tx) => {
    if (patch.costMethod === 'fifo' && (await getSettings(tx)).costMethod !== 'fifo') {
      // Ortalamayla yapılan satışlar parti maliyetinden ayrışmış olabilir; aynı değer iki kez maliyet yazılmasın diye
      // yalnızca bu ürünlerin eldeki partileri ortalama maliyete çekilir.
      await tx.run(
        `UPDATE product_batches SET unit_cost_x100 = (SELECT avg_cost_x100 FROM products WHERE id = product_batches.product_id)
          WHERE remaining > 0 AND product_id IN (
            SELECT p.id FROM products p JOIN product_batches b ON b.product_id = p.id AND b.remaining > 0
             GROUP BY p.id HAVING ABS(SUM(1.0 * b.remaining * b.unit_cost_x100) / SUM(b.remaining) - p.avg_cost_x100) > 1)`);
    }
    for (const [key, value] of Object.entries(patch)) {
      await tx.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
        key,
        JSON.stringify(value),
      ]);
    }
  });
}

/** Rapor ekranlarında ve dışa aktarımlarda gösterilen yöntem açıklaması. */
export const methodNote = (s: Settings): string =>
  `Maliyet: ${s.costMethod === 'fifo' ? 'parti maliyeti (son kullanma tarihi yakın olan, yoksa ilk giren önce çıkar)' : 'ağırlıklı ortalama'}, satış anında kaydedilir. ` +
  `Kâr: ${s.profitVat === 'included' ? 'KDV dahil tutarlarla' : 'KDV ayrıştırılarak'} hesaplanır.`;
