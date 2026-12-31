import type { Href } from 'expo-router';

import type { Db } from '@/db/types';
import { AppError } from '@/lib/errors';
import type { StockCountSummary, StockMovement } from '@/services/stock';

export const getStockCount = (db: Db, id: number) =>
  db.get<Omit<StockCountSummary, 'item_count' | 'difference_count'>>('SELECT * FROM stock_counts WHERE id = ?', [id]);

export async function getStockLevels(db: Db, ids: number[]): Promise<Map<number, number>> {
  const levels = new Map<number, number>();
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500);
    const rows = await db.all<{ id: number; stock_quantity: number }>(
      `SELECT id, stock_quantity FROM products WHERE id IN (${part.map(() => '?').join(',')})`, part);
    rows.forEach((r) => levels.set(r.id, r.stock_quantity));
  }
  return levels;
}

const SOURCES = ['sale', 'sale_cancel', 'sale_return', 'purchase', 'purchase_cancel', 'count'];
export const hasSource = (m: StockMovement): boolean => !!m.reference_id && SOURCES.includes(m.reference_type ?? '');

/** Hareketi doğuran kaydın ekranı. */
export async function movementSource(db: Db, m: StockMovement): Promise<Href> {
  const id = String(m.reference_id);
  if (m.reference_type === 'count') return { pathname: '/stock/counts/[id]', params: { id } };
  if (m.reference_type === 'purchase' || m.reference_type === 'purchase_cancel') return { pathname: '/purchase/[id]', params: { id } };
  if (m.reference_type !== 'sale_return') return { pathname: '/sale/[id]', params: { id } };
  const row = await db.get<{ sale_id: number }>('SELECT sale_id FROM sale_returns WHERE id = ?', [m.reference_id]);
  if (!row) throw new AppError('Kaynak kayıt bulunamadı.');
  return { pathname: '/sale/[id]', params: { id: String(row.sale_id) } };
}
