import type { Db } from '@/db/types';

export interface Settings {
  businessName: string;
  /** Satış anında kaydedilen maliyet hangi yöntemle bulunur? Yalnızca sonraki satışları etkiler. */
  costMethod: 'average' | 'fifo';
  /** Kâr KDV dahil tutarlarla mı, KDV ayrıştırılarak mı gösterilir? */
  profitVat: 'included' | 'excluded';
  allowNegativeStock: boolean;
  defaultVatRate: number;
}
export const DEFAULT_SETTINGS: Settings = {
  businessName: '',
  costMethod: 'average',
  profitVat: 'included',
  allowNegativeStock: false,
  defaultVatRate: 2000,
};

export async function getSettings(db: Db): Promise<Settings> {
  const rows = await db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function updateSettings(db: Db, patch: Partial<Settings>): Promise<void> {
  await db.tx(async (tx) => {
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
  `Maliyet: ${s.costMethod === 'fifo' ? 'FIFO (ilk giren ilk çıkar)' : 'ağırlıklı ortalama'}, satış anında kaydedilir. ` +
  `Kâr: ${s.profitVat === 'included' ? 'KDV dahil tutarlarla' : 'KDV ayrıştırılarak'} hesaplanır.`;
