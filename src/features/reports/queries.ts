import type { Db } from '@/db/types';
import type { Day, DayRange } from '@/lib/dates';
import { formatQty } from '@/lib/numbers';
import { getPosTotalsByDay, posDifference } from '@/services/dayEnd';
import { methodGroup, type MethodGroup, type MovementType, type PaymentMethod } from '@/services/domain';

/** Farklı birimler toplanamaz: "120 adet · 3,5 kg" */
export function unitTotals(rows: { unit: string; quantity: number }[]): string {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.unit, (totals.get(r.unit) ?? 0) + r.quantity);
  return [...totals].filter(([, q]) => q !== 0).sort((a, b) => b[1] - a[1]).map(([unit, q]) => formatQty(q, unit)).join(' · ') || '0';
}

export const getStockByUnit = (db: Db) =>
  db.all<{ unit: string; quantity: number }>('SELECT unit, SUM(MAX(stock_quantity,0)) AS quantity FROM products WHERE is_active = 1 GROUP BY unit');

export interface GroupSalesRow { key: string; name: string; category: string | null; revenue: number }
/** Ürün grubuna göre satış; grubu olmayan ürünler tek satırda toplanır. */
export const getGroupSales = (db: Db, range: DayRange) =>
  db.all<GroupSalesRow>(
    `SELECT COALESCE(g.id, 0) AS key, COALESCE(g.name, 'Grubu olmayan ürünler') AS name, c.name AS category, SUM(f.revenue) AS revenue
       FROM sale_facts f JOIN products p ON p.id = f.product_id LEFT JOIN categories g ON g.id = p.group_id LEFT JOIN categories c ON c.id = g.parent_id
      WHERE f.day BETWEEN ? AND ? GROUP BY g.id ORDER BY revenue DESC`, [range.from, range.to]);

export interface PurchasedProductRow { product_id: number; name: string; unit: string; quantity: number; total: number }
/** İptal edilen alışlar dahil değildir. */
export const getPurchasedProducts = (db: Db, range: DayRange) =>
  db.all<PurchasedProductRow>(
    `SELECT p.id AS product_id, p.name, p.unit, SUM(i.quantity) AS quantity, SUM(i.total_price) AS total
       FROM purchase_items i JOIN purchases a ON a.id = i.purchase_id JOIN products p ON p.id = i.product_id
      WHERE a.status = 'completed' AND a.purchase_day BETWEEN ? AND ? GROUP BY p.id ORDER BY total DESC, p.search_name`, [range.from, range.to]);

export interface MovementTotalRow { type: MovementType; count: number; incoming: number; outgoing: number }
export const getMovementTotals = (db: Db, range: DayRange) =>
  db.all<MovementTotalRow>(
    `SELECT movement_type AS type, COUNT(*) AS count, SUM(CASE WHEN quantity > 0 THEN cost_total ELSE 0 END) AS incoming,
            SUM(CASE WHEN quantity < 0 THEN cost_total ELSE 0 END) AS outgoing
       FROM stock_movements WHERE day BETWEEN ? AND ? GROUP BY movement_type ORDER BY count DESC`, [range.from, range.to]);

/** Ürün başına KDV ayrıştırılmış ciro; KDV hariç kâr marjının paydası. */
export async function getNetOfVat(db: Db, range: DayRange): Promise<Map<number, number>> {
  const rows = await db.all<{ id: number; v: number }>(
    'SELECT product_id AS id, SUM(revenue * 10000.0 / (10000 + vat_rate)) AS v FROM sale_facts WHERE day BETWEEN ? AND ? GROUP BY product_id', [range.from, range.to]);
  return new Map(rows.map((r) => [r.id, r.v]));
}

export interface CancelledSaleRow { id: number; transaction_number: string; sale_day: Day; cancelled_day: Day; total_amount: number; cancel_reason: string | null }
export const getCancelledSales = (db: Db, range: DayRange) =>
  db.all<CancelledSaleRow>(
    `SELECT id, transaction_number, sale_day, cancelled_day, total_amount, cancel_reason FROM sales
      WHERE status = 'cancelled' AND cancelled_day BETWEEN ? AND ? ORDER BY cancelled_at DESC`, [range.from, range.to]);

export interface PosDayRow {
  day: Day;
  /** Yüklenen rapor nakit ve diğer ödemeleri de kapsıyor mu? */
  coversAll: boolean;
  /** Aynı kapsamdaki tutarlar; rapor yoksa pos ve difference null */
  app: number;
  pos: number | null;
  difference: number | null;
  matched: number;
  open: number;
}
/** POS raporu olan ya da kartla satış yapılan günler (yeniden eskiye). */
export async function getPosDays(db: Db, range: DayRange): Promise<PosDayRow[]> {
  const params = [range.from, range.to];
  const payments = await db.all<{ day: Day; method: PaymentMethod; amount: number }>(
    'SELECT day, payment_method AS method, SUM(amount) AS amount FROM payment_facts WHERE day BETWEEN ? AND ? GROUP BY day, payment_method', params);
  const reports = await getPosTotalsByDay(db, range);
  const records = await db.all<{ day: Day; matched: number; open: number }>(
    `SELECT day, SUM(match_status = 'matched') AS matched, SUM(match_status <> 'matched' AND is_confirmed = 0) AS open
       FROM reconciliation_records WHERE day BETWEEN ? AND ? GROUP BY day`, params);

  const groups = new Map<Day, Record<MethodGroup, number>>();
  for (const p of payments) {
    const g = groups.get(p.day) ?? { cash: 0, card: 0, other: 0 };
    g[methodGroup(p.method)] += p.amount;
    groups.set(p.day, g);
  }
  const days = new Set([...reports.keys(), ...[...groups].filter(([, g]) => g.card !== 0).map(([day]) => day)]);
  return [...days].sort().reverse().map((day) => {
    const own = groups.get(day) ?? { cash: 0, card: 0, other: 0 };
    const record = records.find((r) => r.day === day);
    const pos = reports.get(day) ?? null;
    const difference = pos && posDifference(pos, { groups: own });
    const total = pos && (pos.coversAll ? pos.total : pos.card);
    return {
      day, coversAll: !!pos?.coversAll, pos: total, difference,
      app: pos && total !== null && difference !== null ? total - difference : own.card,
      matched: record?.matched ?? 0, open: record?.open ?? 0,
    };
  });
}

export const getUnresolvedPosDays = (db: Db) =>
  db.all<{ day: Day; count: number }>(
    "SELECT day, COUNT(*) AS count FROM reconciliation_records WHERE is_confirmed = 0 AND match_status <> 'matched' GROUP BY day ORDER BY day DESC");

export const getClosingsOfDay = (db: Db, day: Day) =>
  db.all<{ id: number; revision: number; note: string | null; created_at: number }>(
    'SELECT id, revision, note, created_at FROM day_closings WHERE day = ? ORDER BY revision DESC', [day]);
