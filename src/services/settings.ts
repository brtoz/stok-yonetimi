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
  `Maliyet: ${s.costMethod === 'fifo' ? 'FIFO (ilk giren ilk çıkar)' : 'ağırlıklı ortalama'}, satış anında kaydedilir. ` +
  `Kâr: ${s.profitVat === 'included' ? 'KDV dahil tutarlarla' : 'KDV ayrıştırılarak'} hesaplanır.`;
