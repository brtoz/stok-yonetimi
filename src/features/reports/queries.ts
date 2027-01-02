import type { Db } from '@/db/types';
import type { Day, DayRange } from '@/lib/dates';
import { formatQty } from '@/lib/numbers';
import { getPosBranchTotals, posDifference } from '@/services/dayEnd';
import { methodGroup, type MovementType, type SalePaymentMethod } from '@/services/domain';
import { getSalesSummary, getStockReport, inBranch, scopeParams, type Scope, type TillGroups } from '@/services/reports';

export { getStockByUnit } from '@/services/reports';

/** Rapor başlığında ve dışa aktarımda yazan şube; tek şube varken undefined. */
export async function getBranchLabel(db: Db, branchId?: number): Promise<string | undefined> {
  const branches = await db.all<{ id: number; name: string; is_active: number }>('SELECT id, name, is_active FROM branches');
  const own = branches.find((b) => b.id === branchId);
  if (branches.filter((b) => b.is_active).length > 1) return own?.name ?? 'Tüm şubeler';
  return own && !own.is_active ? own.name : undefined;
}

/** Farklı birimler toplanamaz: "120 adet · 3,5 kg" */
export function unitTotals(rows: { unit: string; quantity: number }[]): string {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.unit, (totals.get(r.unit) ?? 0) + r.quantity);
  return [...totals].filter(([, q]) => q !== 0).sort((a, b) => b[1] - a[1]).map(([unit, q]) => formatQty(q, unit)).join(' · ') || '0';
}

/** Bu şubede daha önce bulunmuş, şimdi bitmiş, ama başka şubede olan ürünlerin adları */
export const getTransferable = async (db: Db, branchId: number): Promise<string[]> =>
  (await db.all<{ name: string }>(
    `SELECT p.name FROM product_stock s JOIN products p ON p.id = s.product_id WHERE s.branch_id = ? AND s.quantity <= 0 AND p.is_active = 1
        AND EXISTS (SELECT 1 FROM product_stock o WHERE o.product_id = p.id AND o.branch_id <> s.branch_id AND o.quantity > 0) ORDER BY p.search_name`, [branchId])).map((p) => p.name);

export interface BranchRow { id: number; name: string; revenue: number; profit: number; margin: number | null; sales: number; costValue: number; saleValue: number; passiveCount: number }
/** Aktif şubeler; pasif şube yalnızca dönemde satışı varsa görünür. */
export async function getBranchComparison(db: Db, range: DayRange): Promise<BranchRow[]> {
  const rows: BranchRow[] = [];
  for (const b of await db.all<{ id: number; name: string; is_active: number }>('SELECT id, name, is_active FROM branches ORDER BY id')) {
    const summary = await getSalesSummary(db, { from: range.from, to: range.to, branchId: b.id });
    if (!b.is_active && !summary.saleCount && !summary.netSales) continue;
    const stock = await getStockReport(db, b.id);
    rows.push({
      id: b.id, name: b.is_active ? b.name : `${b.name} (pasif)`, revenue: summary.netSales, profit: summary.grossProfit, margin: summary.margin, sales: summary.saleCount,
      costValue: stock.costValue, saleValue: stock.saleValue, passiveCount: stock.passiveCount,
    });
  }
  return rows.sort((a, b) => b.revenue - a.revenue);
}

export interface GroupSalesRow { key: string; name: string; category: string | null; revenue: number }
/** Ürün grubuna göre satış; grubu olmayan ürünler tek satırda toplanır. */
export const getGroupSales = (db: Db, range: Scope) =>
  db.all<GroupSalesRow>(
    `SELECT COALESCE(g.id, 0) AS key, COALESCE(g.name, 'Grubu olmayan ürünler') AS name, c.name AS category, SUM(f.revenue) AS revenue
       FROM sale_facts f JOIN products p ON p.id = f.product_id LEFT JOIN categories g ON g.id = p.group_id LEFT JOIN categories c ON c.id = g.parent_id
      WHERE f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')} GROUP BY g.id ORDER BY revenue DESC`, scopeParams(range));

export interface PurchasedProductRow { product_id: number; name: string; unit: string; quantity: number; total: number }
/** İptal edilen alışlar dahil değildir. */
export const getPurchasedProducts = (db: Db, range: Scope) =>
  db.all<PurchasedProductRow>(
    `SELECT p.id AS product_id, p.name, p.unit, SUM(i.quantity) AS quantity, SUM(i.total_price) AS total
       FROM purchase_items i JOIN purchases a ON a.id = i.purchase_id JOIN products p ON p.id = i.product_id
      WHERE a.status = 'completed' AND a.purchase_day BETWEEN ? AND ? AND ${inBranch('a.branch_id')} GROUP BY p.id ORDER BY total DESC, p.search_name`, scopeParams(range));

export interface MovementTotalRow { type: MovementType; count: number; incoming: number; outgoing: number }
/** Şubeler arası transfer yalnızca tek şubeye bakılırken giriş veya çıkıştır. */
export const getMovementTotals = (db: Db, range: Scope) =>
  db.all<MovementTotalRow>(
    `SELECT movement_type AS type, COUNT(*) AS count, SUM(CASE WHEN quantity > 0 THEN cost_total ELSE 0 END) AS incoming,
            SUM(CASE WHEN quantity < 0 THEN cost_total ELSE 0 END) AS outgoing
       FROM stock_movements WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')} AND (? IS NOT NULL OR movement_type NOT IN ('transfer_in','transfer_out'))
      GROUP BY movement_type ORDER BY count DESC`, [...scopeParams(range), range.branchId ?? null]);

/** Ürün başına KDV ayrıştırılmış ciro; KDV hariç kâr marjının paydası. */
export async function getNetOfVat(db: Db, range: Scope): Promise<Map<number, number>> {
  const rows = await db.all<{ id: number; v: number }>(
    `SELECT product_id AS id, SUM(revenue * 10000.0 / (10000 + vat_rate)) AS v FROM sale_facts WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY product_id`, scopeParams(range));
  return new Map(rows.map((r) => [r.id, r.v]));
}

export interface CancelledSaleRow { id: number; transaction_number: string; sale_day: Day; cancelled_day: Day; total_amount: number; cancel_reason: string | null }
export const getCancelledSales = (db: Db, range: Scope) =>
  db.all<CancelledSaleRow>(
    `SELECT id, transaction_number, sale_day, cancelled_day, total_amount, cancel_reason FROM sales
      WHERE status = 'cancelled' AND cancelled_day BETWEEN ? AND ? AND ${inBranch('branch_id')} ORDER BY cancelled_at DESC`, scopeParams(range));

export interface PosDayRow {
  day: Day;
  branchId: number;
  branchName: string;
  /** Yüklenen rapor nakit ve diğer ödemeleri de kapsıyor mu? */
  coversAll: boolean;
  /** Aynı kapsamdaki tutarlar; rapor yoksa pos ve difference null */
  app: number;
  pos: number | null;
  difference: number | null;
  matched: number;
  open: number;
}
/**
 * POS raporu olan ya da kartla ödeme alınan gün ve şubeler (yeniden eskiye).
 * Her satır tek şubeye aittir; bir şubenin POS'u diğerinin satışıyla karşılaştırılmaz.
 */
export async function getPosDays(db: Db, range: Scope): Promise<PosDayRow[]> {
  const params = scopeParams(range);
  const payments = await db.all<{ day: Day; branch_id: number; method: SalePaymentMethod; amount: number }>(
    `SELECT day, branch_id, payment_method AS method, SUM(amount) AS amount FROM till_facts
      WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY day, branch_id, payment_method`, params);
  const reports = await getPosBranchTotals(db, range);
  const records = await db.all<{ day: Day; branch_id: number; matched: number; open: number }>(
    `SELECT day, branch_id, SUM(match_status = 'matched') AS matched, SUM(match_status <> 'matched' AND is_confirmed = 0) AS open
       FROM reconciliation_records WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY day, branch_id`, params);
  const names = new Map((await db.all<{ id: number; name: string }>('SELECT id, name FROM branches')).map((b) => [b.id, b.name]));

  const keyOf = (day: Day, branch: number) => `${day}|${branch}`;
  const groups = new Map<string, Required<TillGroups>>();
  const rows = new Map<string, { day: Day; branchId: number }>();
  for (const p of payments) {
    const key = keyOf(p.day, p.branch_id);
    const g = groups.get(key) ?? { cash: 0, card: 0, other: 0, credit: 0 };
    g[methodGroup(p.method)] += p.amount;
    groups.set(key, g);
    if (g.card !== 0) rows.set(key, { day: p.day, branchId: p.branch_id });
    else rows.delete(key);
  }
  const byKey = new Map(reports.map((r) => [keyOf(r.day, r.branchId), r]));
  for (const [key, r] of byKey) rows.set(key, { day: r.day, branchId: r.branchId });
  return [...rows].sort(([, a], [, b]) => b.day.localeCompare(a.day) || a.branchId - b.branchId).map(([key, { day, branchId }]) => {
    const own = groups.get(key) ?? { cash: 0, card: 0, other: 0, credit: 0 };
    const record = records.find((r) => r.day === day && r.branch_id === branchId);
    const pos = byKey.get(key)?.pos ?? null;
    const difference = pos && posDifference(pos, own);
    const total = pos && (pos.coversAll ? pos.total : pos.card);
    return {
      day, branchId, branchName: names.get(branchId) ?? '', coversAll: !!pos?.coversAll, pos: total, difference,
      app: pos && total !== null && difference !== null ? total - difference : own.card,
      matched: record?.matched ?? 0, open: record?.open ?? 0,
    };
  });
}

export const getUnresolvedPosDays = (db: Db, branchId?: number) =>
  db.all<{ day: Day; branch_id: number; branch_name: string; count: number }>(
    `SELECT r.day, r.branch_id, b.name AS branch_name, COUNT(*) AS count FROM reconciliation_records r JOIN branches b ON b.id = r.branch_id
      WHERE r.is_confirmed = 0 AND r.match_status <> 'matched' AND ${inBranch('r.branch_id')} GROUP BY r.day, r.branch_id ORDER BY r.day DESC, r.branch_id`,
    [branchId ?? null, branchId ?? null]);

export const getClosingsOfDay = (db: Db, day: Day, branchId?: number) =>
  db.all<{ id: number; revision: number; note: string | null; created_at: number }>(
    'SELECT id, revision, note, created_at FROM day_closings WHERE day = ? AND branch_id = ? ORDER BY revision DESC', [day, branchId ?? 0]);
