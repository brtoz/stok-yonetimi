import type { Db } from '@/db/types';
import { fromDay, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { blankToNull } from '@/lib/text';

import { getSettings } from './settings';
import { assertExpiry, assertQuantity, BATCH_ORDER } from './stock';

export interface Batch {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  branch_id: number;
  branch_name: string;
  batch_number: string | null;
  expiry_date: Day | null;
  /** Partinin ilk miktarı */
  quantity: number;
  remaining: number;
  unit_cost_x100: number;
  created_at: number;
}
const SELECT = `SELECT b.*, p.name AS product_name, p.unit, br.name AS branch_name FROM product_batches b
  JOIN products p ON p.id = b.product_id JOIN branches br ON br.id = b.branch_id LEFT JOIN stock_movements m ON m.id = b.movement_id`;

/** Eldeki partiler, tüketilecekleri sırayla. */
export const listBatches = (db: Db, productId: number, branchId?: number) =>
  db.all<Batch>(`${SELECT} WHERE b.product_id = ? AND b.remaining > 0 AND (? IS NULL OR b.branch_id = ?) ORDER BY b.branch_id, ${BATCH_ORDER}`, [
    productId, branchId ?? null, branchId ?? null,
  ]);

export type ExpiryStatus = 'expired' | 'today' | 'soon' | 'ok';
export const EXPIRY_LABELS: Record<ExpiryStatus, string> = { expired: 'Tarihi geçti', today: 'Bugün doluyor', soon: 'Yaklaşıyor', ok: 'Uygun' };
export const daysUntil = (day: Day, today: Day = toDay()): number => Math.round((fromDay(day).getTime() - fromDay(today).getTime()) / 864e5);
/** SKT günü ürün hâlâ satılabilir; ertesi gün tarihi geçmiş sayılır. */
export function expiryStatus(expiry: Day, alertDays: number, today: Day = toDay()): ExpiryStatus {
  const days = daysUntil(expiry, today);
  return days < 0 ? 'expired' : days === 0 ? 'today' : days <= alertDays ? 'soon' : 'ok';
}

export interface ExpiringBatch extends Batch { alert_days: number; status: ExpiryStatus; days: number }
/**
 * Uyarı süresine girmiş, bugün dolan veya tarihi geçmiş partiler, yakın tarihliden başlayarak.
 * `withinDays` verilirse uyarı süresi yerine bu ufuk kullanılır.
 */
export async function listExpiring(db: Db, options: { branchId?: number; withinDays?: number } = {}): Promise<ExpiringBatch[]> {
  const today = toDay();
  const { expiryAlertDays } = await getSettings(db);
  const rows = await db.all<Batch & { alert_days: number }>(
    `SELECT * FROM (SELECT b.*, p.name AS product_name, p.unit, br.name AS branch_name, COALESCE(p.expiry_alert_days, ?) AS alert_days
        FROM product_batches b JOIN products p ON p.id = b.product_id JOIN branches br ON br.id = b.branch_id
       WHERE b.remaining > 0 AND b.expiry_date IS NOT NULL AND (? IS NULL OR b.branch_id = ?))
      WHERE expiry_date <= date(?, '+' || COALESCE(?, alert_days) || ' days') ORDER BY expiry_date, product_name, id`,
    [expiryAlertDays, options.branchId ?? null, options.branchId ?? null, today, options.withinDays ?? null]);
  return rows.map((r) => ({ ...r, status: expiryStatus(r.expiry_date!, r.alert_days, today), days: daysUntil(r.expiry_date!, today) }));
}

/** Şubede tarihi geçmiş (dün veya önce dolan) miktar; satış ekranı uyarısı için. */
export async function getExpiredQuantities(db: Db, productIds: number[], branchId: number): Promise<Map<number, number>> {
  if (!productIds.length) return new Map();
  const rows = await db.all<{ product_id: number; q: number }>(
    `SELECT product_id, SUM(remaining) AS q FROM product_batches
      WHERE branch_id = ? AND remaining > 0 AND expiry_date < ? AND product_id IN (${productIds.map(() => '?').join(',')}) GROUP BY product_id`,
    [branchId, toDay(), ...productIds]);
  return new Map(rows.map((r) => [r.product_id, r.q]));
}

/**
 * Eldeki partinin SKT/lot bilgisini düzeltir. `quantity` kalan miktardan azsa parti
 * bölünür ve yeni bilgi yalnızca ayrılan kısma yazılır. Stok ve maliyet değişmez.
 */
export function updateBatch(db: Db, id: number, input: { expiryDate: Day | null; batchNumber?: string | null; quantity?: number }): Promise<void> {
  return db.tx(async (tx) => {
    assertExpiry(input.expiryDate);
    const batch = await tx.get<Batch & { movement_id: number; origin_id: number | null }>(`${SELECT} WHERE b.id = ?`, [id]);
    if (!batch || batch.remaining <= 0) throw new AppError('Parti bulunamadı veya tükenmiş.', 'not_found');
    const quantity = input.quantity ?? batch.remaining;
    assertQuantity(quantity, batch.unit, batch.product_name);
    if (quantity > batch.remaining) throw new AppError('Miktar, partide kalandan fazla olamaz.');
    const number = blankToNull(input.batchNumber);
    if (quantity === batch.remaining) {
      await tx.run('UPDATE product_batches SET expiry_date = ?, batch_number = ? WHERE id = ?', [input.expiryDate, number, id]);
      return;
    }
    await tx.run('UPDATE product_batches SET quantity = quantity - ?, remaining = remaining - ? WHERE id = ?', [quantity, quantity, id]);
    await tx.run(
      `INSERT INTO product_batches (product_id, branch_id, movement_id, quantity, remaining, unit_cost_x100, batch_number, expiry_date, origin_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [batch.product_id, batch.branch_id, batch.movement_id, quantity, quantity, batch.unit_cost_x100, number, input.expiryDate, batch.origin_id ?? id, Date.now()]);
  });
}

