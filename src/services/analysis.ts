import type { Db } from '@/db/types';
import { addDays, fromDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { costTotal, QTY } from '@/lib/numbers';

import { daysUntil, listExpiring, type ExpiringBatch } from './batches';
import { isFractional } from './domain';
import { getProductSales, getSalesSummary, inBranch, scopeParams, type ProductSalesRow, type Scope } from './reports';
import { getSettings } from './settings';

/*
 * Gelişmiş analizler. Ciro ve kâr diğer raporlarla aynı kaynaktan (`sale_facts`) gelir.
 * Talep ölçen analizler (sipariş, hareketsiz stok, yoğunluk, birlikte satış) satışın
 * yapıldığı güne bakar; sonradan iptal edilen satış hiç yapılmamış sayılır.
 */
export const dayCount = (range: DayRange): number => daysUntil(range.to, range.from) + 1;

/* ---------- 1. ABC ---------- */

export type AbcClass = 'A' | 'B' | 'C';
export interface AbcRow extends ProductSalesRow {
  value: number;
  /** Pozitif toplam içindeki pay ve birikimli pay (%); katkısı sıfır veya eksi olanda null */
  share: number | null;
  cumulative: number | null;
  class: AbcClass;
}
/** Kendisinden öncekilerin toplamı %80'in altındaysa A, %95'in altındaysa B, kalanı C. */
export function classifyAbc(rows: ProductSalesRow[], metric: 'revenue' | 'profit'): AbcRow[] {
  const sorted = [...rows].sort((a, b) => b[metric] - a[metric]);
  const total = sorted.reduce((t, r) => t + Math.max(0, r[metric]), 0);
  let before = 0;
  return sorted.map((row) => {
    const value = row[metric];
    if (value <= 0) return { ...row, value, share: null, cumulative: null, class: 'C' };
    const abc: AbcClass = before * 100 < total * 80 ? 'A' : before * 100 < total * 95 ? 'B' : 'C';
    before += value;
    return { ...row, value, share: (value / total) * 100, cumulative: (before / total) * 100, class: abc };
  });
}
export const getAbc = async (db: Db, scope: Scope, metric: 'revenue' | 'profit') => classifyAbc(await getProductSales(db, scope), metric);

/* ---------- Geçmiş stok ---------- */

export interface StockHistory {
  /** Gün sonu stoklarının toplamı (binde bir × gün); eksi stok sıfır sayılır */
  stockDays: number;
  /** Günün en az bir anında stokta bulunduğu ya da satıldığı gün sayısı */
  availableDays: number;
}
/** Bugünkü stoktan hareketler geri alınarak aralıktaki günlük stok bulunur. */
export async function getStockHistory(db: Db, scope: Scope): Promise<Map<number, StockHistory>> {
  const branch = scope.branchId ?? null;
  const current = await db.all<{ id: number; q: number }>(
    `SELECT p.id, CASE WHEN ? IS NULL THEN p.stock_quantity ELSE COALESCE(s.quantity, 0) END AS q
       FROM products p LEFT JOIN product_stock s ON s.product_id = p.id AND s.branch_id = ?`, [branch, branch]);
  // Transfer işletme toplamını değiştirmez; bütün şubeler birlikteyken giriş sayılmamalıdır.
  const moves = await db.all<{ id: number; day: Day; net: number; incoming: number }>(
    `SELECT product_id AS id, day, SUM(quantity) AS net, MAX(quantity) AS incoming FROM stock_movements
      WHERE day >= ? AND ${inBranch('branch_id')} AND (? IS NOT NULL OR movement_type NOT IN ('transfer_in','transfer_out'))
      GROUP BY product_id, day ORDER BY day DESC`, [scope.from, branch, branch, branch]);
  const byProduct = new Map<number, typeof moves>();
  for (const move of moves) {
    const list = byProduct.get(move.id);
    if (list) list.push(move); else byProduct.set(move.id, [move]);
  }
  // Sonradan girilen satışın hareketi kayıt günündedir; ürün satıldığı gün satıştaydı.
  const soldDays = new Map<number, Day[]>();
  for (const s of await db.all<{ id: number; day: Day }>(
    `SELECT DISTINCT i.product_id AS id, s.sale_day AS day FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE s.sale_day BETWEEN ? AND ? AND ${inBranch('s.branch_id')}`, scopeParams(scope))) {
    const list = soldDays.get(s.id);
    if (list) list.push(s.day); else soldDays.set(s.id, [s.day]);
  }
  return new Map(current.map(({ id, q }) => {
    const sold = soldDays.get(id) ?? [];
    let stock = q;
    let stockDays = 0;
    let availableDays = 0;
    let end = scope.to;
    const quiet = (from: Day) => {
      const days = Math.max(0, dayCount({ from, to: end }));
      if (stock > 0) { stockDays += stock * days; availableDays += days; } else availableDays += sold.filter((d) => d >= from && d <= end).length;
    };
    for (const move of byProduct.get(id) ?? []) {
      if (move.day <= scope.to) {
        quiet(addDays(move.day, 1));
        stockDays += Math.max(0, stock);
        if (stock > 0 || stock - move.net > 0 || move.incoming > 0 || sold.includes(move.day)) availableDays++;
        end = addDays(move.day, -1);
      }
      stock -= move.net;
    }
    quiet(scope.from);
    return [id, { stockDays, availableDays }];
  }));
}

/* ---------- Tarihi geçmiş stok ---------- */

export interface CostedBatch extends ExpiringBatch { cost: number }
/** SKT'si girilmiş bütün partiler. Maliyet, parti elden çıkarılsa yazılacak tutardır: FIFO'da parti, değilse ortalama maliyet. */
export async function listDatedBatches(db: Db, branchId?: number): Promise<CostedBatch[]> {
  return withAccountingCost(db, await listExpiring(db, { branchId, withinDays: 36_500 }));
}
/** Partinin maliyeti, fireye ayrılınca kayda geçecek yöntemle (FIFO: parti, ortalama: ürün) hesaplanır. */
export async function withAccountingCost(db: Db, batches: ExpiringBatch[]): Promise<CostedBatch[]> {
  const fifo = (await getSettings(db)).costMethod === 'fifo';
  const averages = fifo ? null : new Map((await db.all<{ id: number; c: number }>('SELECT id, avg_cost_x100 AS c FROM products')).map((p) => [p.id, p.c]));
  return batches.map((b) => ({ ...b, cost: costTotal(b.remaining, averages?.get(b.product_id) ?? b.unit_cost_x100) }));
}
/** SKT takibi açık ürünlerin tarihi girilmemiş partileri */
export const countUndatedBatches = async (db: Db, branchId?: number): Promise<number> =>
  (await db.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM product_batches b JOIN products p ON p.id = b.product_id
      WHERE p.track_expiry = 1 AND p.is_active = 1 AND b.remaining > 0 AND b.expiry_date IS NULL AND ${inBranch('b.branch_id')}`, [branchId ?? null, branchId ?? null]))!.n;

/* ---------- 2. Sipariş önerisi ---------- */

export const MIN_EVIDENCE_DAYS = 7;
export interface ReorderInput { sold: number; availableDays: number; targetDays: number; stock: number; minimum: number; maximum: number | null; unit: string }
/** Hedef stok = günlük satış × hedef gün + minimum stok. Tartılan ürün 0,1 birime, diğerleri tama yuvarlanır. */
export function suggestOrder(i: ReorderInput): { quantity: number; capped: boolean } {
  const step = isFractional(i.unit) ? QTY / 10 : QTY;
  const demand = i.sold > 0 && i.availableDays > 0 ? (i.sold * i.targetDays) / i.availableDays : 0;
  const quantity = Math.max(0, Math.ceil((demand + i.minimum - i.stock) / step - 1e-9) * step);
  if (i.maximum === null || i.stock + quantity <= i.maximum) return { quantity, capped: false };
  return { quantity: Math.max(0, Math.floor((i.maximum - i.stock) / step) * step), capped: true };
}

export interface ReorderRow {
  id: number;
  name: string;
  barcode: string | null;
  unit: string;
  /** Satılabilir stok: tarihi geçmiş miktar düşülmüştür */
  stock: number;
  expired: number;
  /** Şube seçiliyken diğer şubelerdeki toplam */
  elsewhere: number;
  sold: number;
  availableDays: number;
  /** Stokta olduğu gün başına satış (binde bir); hiç stokta olmadıysa null */
  dailyRate: number | null;
  /** Stokun yeteceği tam gün sayısı; satış yoksa null */
  coverDays: number | null;
  suggested: number;
  capped: boolean;
  /** Son alış fiyatıyla tahmini tutar */
  cost: number;
}
/** `window` günlük dönem dün biter: yarım kalan bugün ortalamayı düşürmesin. */
export async function getReorder(db: Db, options: { window: number; targetDays: number; branchId?: number; today?: Day }): Promise<ReorderRow[]> {
  const { branchId, targetDays } = options;
  const today = options.today ?? toDay();
  const scope: Scope = { from: addDays(today, -options.window), to: addDays(today, -1), branchId };
  const history = await getStockHistory(db, scope);
  const expired = new Map<number, number>();
  for (const b of await listExpiring(db, { branchId, withinDays: 0 })) {
    if (b.status === 'expired') expired.set(b.product_id, (expired.get(b.product_id) ?? 0) + b.remaining);
  }
  const rows = await db.all<{ id: number; name: string; barcode: string | null; unit: string; total: number; stock: number; minimum_stock: number; maximum_stock: number | null; purchase_price: number; sold: number }>(
    `SELECT p.id, p.name, b.barcode, p.unit, p.stock_quantity AS total, CASE WHEN ? IS NULL THEN p.stock_quantity ELSE COALESCE(st.quantity, 0) END AS stock,
            p.minimum_stock, p.maximum_stock, p.purchase_price, COALESCE(d.sold, 0) AS sold
       FROM products p LEFT JOIN product_barcodes b ON b.product_id = p.id AND b.is_primary = 1
       LEFT JOIN product_stock st ON st.product_id = p.id AND st.branch_id = ?
       LEFT JOIN (SELECT i.product_id, SUM(i.quantity - i.returned_quantity) AS sold FROM sale_items i JOIN sales s ON s.id = i.sale_id
                   WHERE s.status <> 'cancelled' AND s.sale_day BETWEEN ? AND ? AND ${inBranch('s.branch_id')} GROUP BY i.product_id) d ON d.product_id = p.id
      WHERE p.is_active = 1 ORDER BY p.search_name`, [branchId ?? null, branchId ?? null, ...scopeParams(scope)]);
  return rows.map((r) => {
    const gone = expired.get(r.id) ?? 0;
    const stock = r.stock - gone;
    const { availableDays } = history.get(r.id)!;
    const dailyRate = availableDays > 0 ? r.sold / availableDays : null;
    // Minimum ve maksimum stok işletmenin tamamı için tanımlıdır; tek şubeye uygulanmaz.
    const { quantity, capped } = suggestOrder({
      sold: r.sold, availableDays, targetDays, stock, unit: r.unit, minimum: branchId ? 0 : r.minimum_stock, maximum: branchId ? null : r.maximum_stock,
    });
    return {
      id: r.id, name: r.name, barcode: r.barcode, unit: r.unit, stock, expired: gone, elsewhere: branchId ? r.total - r.stock : 0, sold: r.sold, availableDays,
      dailyRate, coverDays: dailyRate ? Math.max(0, Math.floor(stock / dailyRate + 1e-9)) : null, suggested: quantity, capped, cost: Math.round((quantity * r.purchase_price) / QTY),
    };
  });
}

/* ---------- 3. Hareketsiz stok ---------- */

export interface SlowRow { id: number; name: string; barcode: string | null; unit: string; stock: number; cost: number; lastSale: Day | null; idleDays: number | null }
/**
 * Son `days` gün boyunca (bugün dahil) stokta olduğu hâlde hiç satılmayan ürünler, bağlı maliyete göre.
 * Bu sürenin tamamında stokta olmayanlar için yargıya varılmaz; sayıları `undecided` ile döner.
 * Pasif ürün önerilmez ama `stockCost` içindedir; toplam, stok raporundaki değerle aynıdır.
 */
export async function getSlowStock(db: Db, options: { days: number; branchId?: number; today?: Day }): Promise<{ rows: SlowRow[]; undecided: number; stockCost: number }> {
  const { days } = options;
  const branch = options.branchId ?? null;
  const today = options.today ?? toDay();
  const from = addDays(today, 1 - days);
  const history = await getStockHistory(db, { from, to: today, branchId: options.branchId });
  const all = await db.all<{ id: number; name: string; barcode: string | null; unit: string; stock: number; avg: number; active: number; last_sale: Day | null }>(
    `SELECT * FROM (SELECT p.id, p.name, b.barcode, p.unit, p.search_name, p.is_active AS active, p.avg_cost_x100 AS avg, CASE WHEN ? IS NULL THEN p.stock_quantity ELSE COALESCE(st.quantity, 0) END AS stock,
        (SELECT MAX(s.sale_day) FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE i.product_id = p.id AND s.status <> 'cancelled' AND ${inBranch('s.branch_id')}) AS last_sale
       FROM products p LEFT JOIN product_barcodes b ON b.product_id = p.id AND b.is_primary = 1 LEFT JOIN product_stock st ON st.product_id = p.id AND st.branch_id = ?) WHERE stock > 0 ORDER BY search_name`, [branch, branch, branch, branch]);
  const idle = all.filter((p) => p.active && (!p.last_sale || p.last_sale < from));
  const known = idle.filter((p) => history.get(p.id)!.availableDays >= days);
  return {
    undecided: idle.length - known.length,
    stockCost: all.reduce((t, p) => t + costTotal(p.stock, p.avg), 0),
    rows: known.map((p) => ({
      id: p.id, name: p.name, barcode: p.barcode, unit: p.unit, stock: p.stock, cost: costTotal(p.stock, p.avg), lastSale: p.last_sale, idleDays: p.last_sale ? daysUntil(today, p.last_sale) : null,
    })).sort((a, b) => b.cost - a.cost),
  };
}

/* ---------- 4. Stok devir hızı ---------- */

/** Dönemdeki devir (kez) ve ortalama stokta kalma süresi (gün). Hesaplanamıyorsa null. */
export interface Turnover { turnover: number | null; daysInStock: number | null }
export function turnoverOf(sold: number, stockDays: number, days: number): Turnover {
  return sold > 0 && stockDays > 0 ? { turnover: (sold * days) / stockDays, daysInStock: stockDays / sold } : { turnover: null, daysInStock: null };
}
export interface TurnoverRow extends Turnover { id: number; name: string; unit: string; sold: number; averageStock: number; averageCost: number }
/**
 * Ürün devri miktarla, toplam devir güncel ortalama maliyetle ağırlıklandırılarak bulunur;
 * böylece eski ve yeni alış fiyatları birbirine karışmaz.
 */
export async function getTurnover(db: Db, scope: Scope): Promise<{ rows: TurnoverRow[]; total: Turnover; averageCost: number }> {
  const days = dayCount(scope);
  const history = await getStockHistory(db, scope);
  const sales = new Map((await getProductSales(db, scope)).map((p) => [p.product_id, p.quantity]));
  const products = await db.all<{ id: number; name: string; unit: string; avg: number }>('SELECT id, name, unit, avg_cost_x100 AS avg FROM products ORDER BY search_name');
  let soldCost = 0;
  let stockCostDays = 0;
  const rows: TurnoverRow[] = [];
  for (const p of products) {
    const { stockDays } = history.get(p.id)!;
    const sold = sales.get(p.id) ?? 0;
    if (!stockDays && !sold) continue;
    soldCost += sold * p.avg;
    stockCostDays += stockDays * p.avg;
    rows.push({ id: p.id, name: p.name, unit: p.unit, sold, averageStock: Math.round(stockDays / days), averageCost: Math.round((stockDays * p.avg) / days / (QTY * 100)), ...turnoverOf(sold, stockDays, days) });
  }
  // En yavaş dönen üstte; hiç satılmayanlar en üstte, stoku ölçülemeyenler en altta
  const key = (r: TurnoverRow) => r.turnover ?? (r.averageStock > 0 ? 0 : Infinity);
  rows.sort((a, b) => (key(a) === key(b) ? b.averageCost - a.averageCost : key(a) - key(b)));
  return { rows, total: turnoverOf(soldCost, stockCostDays, days), averageCost: Math.round(stockCostDays / days / (QTY * 100)) };
}

/* ---------- 5. Yoğun saat ve günler ---------- */

export interface BusyHour { hour: number; count: number; total: number }
export interface BusyWeekday { /** 0: pazartesi */ weekday: number; days: number; count: number; total: number }
export interface BusyTimes { from: Day; to: Day; count: number; total: number; hours: BusyHour[]; weekdays: BusyWeekday[] }
/** İptal edilmemiş satışlar, yapıldıkları yerel saate göre. İade satışın yoğunluğunu değiştirmez. İlk satıştan önceki günler ortalamaya katılmaz. */
export async function getBusyTimes(db: Db, scope: Scope): Promise<BusyTimes> {
  const sales = await db.all<{ sale_at: number; sale_day: Day; total_amount: number }>(
    `SELECT sale_at, sale_day, total_amount FROM sales WHERE status <> 'cancelled' AND sale_day BETWEEN ? AND ? AND ${inBranch('branch_id')}`, scopeParams(scope));
  const first = (await db.get<{ d: Day | null }>(`SELECT MIN(sale_day) AS d FROM sales WHERE ${inBranch('branch_id')}`, [scope.branchId ?? null, scope.branchId ?? null]))!.d;
  const from = first && first > scope.from ? first : scope.from;
  const hours = Array.from({ length: 24 }, (_, hour): BusyHour => ({ hour, count: 0, total: 0 }));
  const weekdays = Array.from({ length: 7 }, (_, weekday): BusyWeekday => ({ weekday, days: 0, count: 0, total: 0 }));
  const weekday = (day: Day) => (fromDay(day).getDay() + 6) % 7;
  for (let day = from; day <= scope.to; day = addDays(day, 1)) weekdays[weekday(day)].days++;
  for (const s of sales) {
    for (const slot of [hours[new Date(s.sale_at).getHours()], weekdays[weekday(s.sale_day)]]) {
      slot.count++;
      slot.total += s.total_amount;
    }
  }
  return { from, to: scope.to, count: sales.length, total: sales.reduce((t, s) => t + s.total_amount, 0), hours, weekdays };
}

/* ---------- 6. Dönem karşılaştırması ---------- */

/** Önceki eşit dönem. Süren dönemde, önceki dönemin yalnızca aynı uzunluktaki baş kısmı alınır. */
export function comparisonRanges(range: DayRange, today: Day = toDay()): { current: DayRange; previous: DayRange; partial: boolean } {
  const length = dayCount(range);
  const partial = range.to > today && range.from <= today;
  const current = { from: range.from, to: partial ? today : range.to };
  return { current, previous: { from: addDays(current.from, -length), to: addDays(current.to, -length) }, partial };
}
/** Yüzde değişim; önceki değer sıfır veya eksiyse anlamlı değildir. */
export const changeOf = (current: number, previous: number): number | null => (previous > 0 ? ((current - previous) / previous) * 100 : null);

export interface PeriodFigures { revenue: number; profit: number; purchases: number; returns: number; count: number; basket: number | null; products: number }
export interface ProductChange { id: number; name: string; unit: string; current: number; previous: number; difference: number }
export async function comparePeriods(db: Db, current: Scope, previous: Scope) {
  const load = async (scope: Scope) => {
    const summary = await getSalesSummary(db, scope);
    const products = await getProductSales(db, scope);
    const baskets = (await db.get<{ n: number; total: number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_amount), 0) AS total FROM sales WHERE status <> 'cancelled' AND sale_day BETWEEN ? AND ? AND ${inBranch('branch_id')}`, scopeParams(scope)))!;
    const figures: PeriodFigures = {
      revenue: summary.netSales, profit: summary.grossProfit, purchases: summary.purchaseTotal, returns: summary.returnTotal,
      count: baskets.n, basket: baskets.n ? Math.round(baskets.total / baskets.n) : null, products: products.filter((p) => p.quantity > 0).length,
    };
    return { figures, products };
  };
  const first = (await db.get<{ d: Day | null }>(`SELECT MIN(sale_day) AS d FROM sales WHERE ${inBranch('branch_id')}`, [current.branchId ?? null, current.branchId ?? null]))!.d;
  const now = await load(current);
  const before = await load(previous);
  const changes = new Map<number, ProductChange>();
  for (const [key, list] of [['current', now.products], ['previous', before.products]] as const) {
    for (const p of list) {
      const row = changes.get(p.product_id) ?? { id: p.product_id, name: p.name, unit: p.unit, current: 0, previous: 0, difference: 0 };
      row[key] = p.revenue;
      row.difference = row.current - row.previous;
      changes.set(p.product_id, row);
    }
  }
  const sorted = [...changes.values()].sort((a, b) => b.difference - a.difference);
  return {
    current: now.figures, previous: before.figures,
    /** Önceki dönem ilk satıştan önce başlıyorsa ilk satış günü; karşılaştırma eksik veriye dayanır */
    startedAt: first && first > previous.from ? first : null,
    risers: sorted.filter((c) => c.difference > 0), fallers: sorted.filter((c) => c.difference < 0).reverse(),
  };
}

/* ---------- 7. Kayıplar ---------- */

export type LossKind = 'waste' | 'count_shortage' | 'return';
export const LOSS_LABELS: Record<LossKind, string> = { waste: 'Fire / bozulma', count_shortage: 'Sayım eksiği', return: 'Tekrar satılamayan iade' };
export interface LossRow { kind: LossKind; id: number; name: string; unit: string; records: number; quantity: number; cost: number }
/** Maliyetle kayıplar. Sayım fazlası düşülmez, `surplus` ile ayrıca döner. */
export async function getLosses(db: Db, scope: Scope): Promise<{ rows: LossRow[]; surplus: number }> {
  const rows = await db.all<LossRow>(
    `SELECT x.kind, x.product_id AS id, p.name, p.unit, COUNT(*) AS records, SUM(x.quantity) AS quantity, SUM(x.cost) AS cost FROM (
        SELECT movement_type AS kind, product_id, -quantity AS quantity, cost_total AS cost, day, branch_id FROM stock_movements WHERE movement_type IN ('waste','count_shortage')
        UNION ALL
        SELECT 'return', i.product_id, ri.quantity, ri.cost_total, r.return_day, r.branch_id FROM sale_return_items ri
          JOIN sale_returns r ON r.id = ri.return_id JOIN sale_items i ON i.id = ri.sale_item_id WHERE ri.restockable = 0
      ) x JOIN products p ON p.id = x.product_id
      WHERE x.day BETWEEN ? AND ? AND ${inBranch('x.branch_id')} GROUP BY x.kind, x.product_id ORDER BY cost DESC, p.search_name`, scopeParams(scope));
  const surplus = await db.get<{ v: number }>(
    `SELECT COALESCE(SUM(cost_total), 0) AS v FROM stock_movements WHERE movement_type = 'count_surplus' AND day BETWEEN ? AND ? AND ${inBranch('branch_id')}`, scopeParams(scope));
  return { rows, surplus: surplus!.v };
}

/* ---------- 8. Birlikte satılanlar ---------- */

export const MIN_PAIR_COUNT = 3;
export interface PairRow {
  /** Oranın hesaplandığı ürün: ikisinden daha az sepette olan */
  a: { id: number; name: string; baskets: number };
  b: { id: number; name: string; baskets: number };
  count: number;
  /** Bütün satışlar içindeki pay (%) */
  support: number;
  /** a içeren satışların yüzde kaçında b de var */
  confidence: number;
  /** Ürünler birbirinden bağımsız satılsaydı beklenenin kaç katı */
  lift: number;
}
/** İptal edilen satışlar ve tamamı iade edilen satırlar sayılmaz. Aynı ürün satışta birden çok satırdaysa bir kez sayılır. */
export async function getPairs(db: Db, scope: Scope, limit = 100, minimum = MIN_PAIR_COUNT): Promise<{ baskets: number; multi: number; pairCount: number; rows: PairRow[] }> {
  const basket = `basket AS (SELECT DISTINCT i.sale_id, i.product_id FROM sale_items i JOIN sales s ON s.id = i.sale_id
     WHERE s.status <> 'cancelled' AND i.quantity > i.returned_quantity AND s.sale_day BETWEEN ? AND ? AND ${inBranch('s.branch_id')})`;
  const params = scopeParams(scope);
  const totals = (await db.get<{ baskets: number; multi: number }>(
    `WITH ${basket} SELECT COUNT(*) AS baskets, COALESCE(SUM(n > 1), 0) AS multi FROM (SELECT COUNT(*) AS n FROM basket GROUP BY sale_id)`, params))!;
  const singles = new Map((await db.all<{ id: number; name: string; baskets: number }>(
    `WITH ${basket} SELECT p.id, p.name, COUNT(*) AS baskets FROM basket b JOIN products p ON p.id = b.product_id GROUP BY p.id`, params)).map((p) => [p.id, p]));
  const pairs = await db.all<{ a: number; b: number; n: number }>(
    `WITH ${basket} SELECT x.product_id AS a, y.product_id AS b, COUNT(*) AS n FROM basket x JOIN basket y ON y.sale_id = x.sale_id AND y.product_id > x.product_id
      GROUP BY x.product_id, y.product_id HAVING n >= ? ORDER BY n DESC, a, b`, [...params, minimum]);
  return {
    ...totals, pairCount: pairs.length,
    rows: pairs.slice(0, limit).map(({ a, b, n }) => {
      const [rare, common] = [singles.get(a)!, singles.get(b)!].sort((x, y) => x.baskets - y.baskets);
      return { a: rare, b: common, count: n, support: (n / totals.baskets) * 100, confidence: (n / rare.baskets) * 100, lift: (n * totals.baskets) / (rare.baskets * common.baskets) };
    }),
  };
}
