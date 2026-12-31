import type { Href } from 'expo-router';

import type { Db } from '@/db/types';
import { AppError } from '@/lib/errors';
import type { StockCountSummary, StockMovement } from '@/services/stock';

export const getStockCount = (db: Db, id: number) =>
  db.get<Omit<StockCountSummary, 'item_count' | 'difference_count'>>('SELECT c.*, b.name AS branch_name FROM stock_counts c JOIN branches b ON b.id = c.branch_id WHERE c.id = ?', [id]);

/** Ürünlerin verilen şubedeki stoku */
export async function getStockLevels(db: Db, ids: number[], branchId: number): Promise<Map<number, number>> {
  const levels = new Map<number, number>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const rows = await db.all<{ id: number; quantity: number }>(
      `SELECT p.id, COALESCE(s.quantity, 0) AS quantity FROM products p LEFT JOIN product_stock s ON s.product_id = p.id AND s.branch_id = ?
        WHERE p.id IN (${part.map(() => '?').join(',')})`, [branchId, ...part]);
    rows.forEach((r) => levels.set(r.id, r.quantity));
  }
  return levels;
}

const SOURCES = ['sale', 'sale_cancel', 'sale_return', 'purchase', 'purchase_cancel', 'count', 'transfer'];
export const hasSource = (m: StockMovement): boolean => !!m.reference_id && SOURCES.includes(m.reference_type ?? '');

/** Hareketi doğuran kaydın ekranı. */
export async function movementSource(db: Db, m: StockMovement): Promise<Href> {
  const id = String(m.reference_id);
  if (m.reference_type === 'count') return { pathname: '/stock/counts/[id]', params: { id } };
  if (m.reference_type === 'transfer') return { pathname: '/transfer/[id]', params: { id } };
  if (m.reference_type === 'purchase' || m.reference_type === 'purchase_cancel') return { pathname: '/purchase/[id]', params: { id } };
  if (m.reference_type !== 'sale_return') return { pathname: '/sale/[id]', params: { id } };
  const row = await db.get<{ sale_id: number }>('SELECT sale_id FROM sale_returns WHERE id = ?', [m.reference_id]);
  if (!row) throw new AppError('Kaynak kayıt bulunamadı.');
  return { pathname: '/sale/[id]', params: { id: String(row.sale_id) } };
}
