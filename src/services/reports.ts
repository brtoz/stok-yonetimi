import type { Db } from '@/db/types';
import { addDays, fromDay, monthName, startOfWeek, toDay, type Day, type DayRange } from '@/lib/dates';

import { methodGroup, PAYMENT_METHODS, type MethodGroup, type PaymentMethod, type SalePaymentMethod } from './domain';
import { getSettings, type Settings } from './settings';

/*
 * Bütün rakamlar `sale_facts` ve `payment_facts` görünümlerinden gelir:
 * satış (+), iptal (−, iptal günü), iade (−, iade günü).
 */
/** Tarih aralığı ve isteğe bağlı şube; şube verilmezse bütün işletme. */
export interface Scope extends DayRange { branchId?: number }
/** `BETWEEN ? AND ? AND BRANCH` sorgularının parametreleri */
export const scopeParams = (s: Scope): (string | number | null)[] => [s.from, s.to, s.branchId ?? null, s.branchId ?? null];
export const inBranch = (column: string) => `(? IS NULL OR ${column} = ?)`;

const PROFIT: Record<Settings['profitVat'], string> = {
  included: '(f.revenue - f.cost)',
  excluded: 'CAST(ROUND((f.revenue - f.cost) * 10000.0 / (10000 + f.vat_rate)) AS INTEGER)',
};
/** `sale_facts f` satırının kârı; KDV tercihi ayarlardan gelir. */
export const profitSql = async (db: Db) => PROFIT[(await getSettings(db)).profitVat];

export interface SalesSummary {
  /** Aralıkta yapılan satışların toplamı (indirim düşülmüş, iade/iptal düşülmemiş) */
  grossSales: number;
  saleCount: number;
  cancelTotal: number;
  cancelCount: number;
  returnTotal: number;
  returnCount: number;
  /** Ciro = grossSales − cancelTotal − returnTotal */
  netSales: number;
  /** Net satılan miktar (binde bir birim, tüm birimler toplanır) */
  quantity: number;
  discountTotal: number;
  cost: number;
  grossProfit: number;
  margin: number | null;
  purchaseTotal: number;
  /** Satış ödemeleri (iade ve iptal düşülmüş); toplamı ciroya eşittir. `credit` yalnızca veresiye varsa bulunur. */
  payments: Record<PaymentMethod, number> & { credit?: number };
  /** Satışlardan gelen para; veresiye ve tahsilat içinde değildir. */
  groups: Record<MethodGroup, number>;
  /** Veresiye tahsilatı ve müşteriye geri verilen para; ciroya girmez. Hareket yoksa ve eski arşivlerde bulunmaz. */
  collections?: Collections;
}
export interface Collections {
  /** İptaller düşülmüş tahsilat */
  received: Record<PaymentMethod, number>;
  /** İptaller düşülmüş para iadesi (artı tutar) */
  paidBack: Record<PaymentMethod, number>;
  receivedTotal: number;
  paidBackTotal: number;
}
/** Kasaya ve POS'a yansıması gereken para: satışlar + tahsilat − para iadesi. `credit`: aynı aralığın net veresiye satışı. */
export interface TillGroups extends Record<MethodGroup, number> { credit?: number }
export function tillGroups({ groups, payments, collections }: Pick<SalesSummary, 'groups' | 'payments' | 'collections'>): TillGroups {
  const till: TillGroups = { ...groups, ...(payments.credit ? { credit: payments.credit } : {}) };
  if (collections) for (const m of PAYMENT_METHODS) till[methodGroup(m)] += collections.received[m] - collections.paidBack[m];
  return till;
}

const noMoney = () => Object.fromEntries(PAYMENT_METHODS.map((m) => [m, 0])) as Record<PaymentMethod, number>;
export async function getCollections(db: Db, range: Scope): Promise<Collections> {
  const rows = await db.all<{ payment_method: PaymentMethod; received: number; paid_back: number }>(
    `SELECT payment_method, COALESCE(SUM(CASE WHEN kind LIKE 'collection%' THEN amount END),0) AS received, COALESCE(-SUM(CASE WHEN kind LIKE 'payback%' THEN amount END),0) AS paid_back
       FROM till_facts WHERE customer_id IS NOT NULL AND day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY payment_method`, scopeParams(range));
  const result: Collections = { received: noMoney(), paidBack: noMoney(), receivedTotal: 0, paidBackTotal: 0 };
  for (const row of rows) {
    result.received[row.payment_method] = row.received;
    result.paidBack[row.payment_method] = row.paid_back;
    result.receivedTotal += row.received;
    result.paidBackTotal += row.paid_back;
  }
  return result;
}

export async function getSalesSummary(db: Db, range: Scope): Promise<SalesSummary> {
  const params = scopeParams(range);
  const profit = await profitSql(db);
  const kinds = await db.all<{ kind: string; refs: number; revenue: number; quantity: number; discount: number; cost: number; profit: number }>(
    `SELECT f.kind, COUNT(DISTINCT f.ref_id) AS refs, SUM(f.revenue) AS revenue, SUM(f.quantity) AS quantity,
            SUM(f.discount) AS discount, SUM(f.cost) AS cost, SUM(${profit}) AS profit
       FROM sale_facts f WHERE f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')} GROUP BY f.kind`, params);
  const methods = await db.all<{ payment_method: SalePaymentMethod; amount: number }>(
    `SELECT payment_method, SUM(amount) AS amount FROM payment_facts WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY payment_method`, params);
  const purchases = await db.get<{ total: number }>(
    `SELECT COALESCE(SUM(total_amount),0) AS total FROM purchases WHERE status = 'completed' AND purchase_day BETWEEN ? AND ? AND ${inBranch('branch_id')}`, params);

  const of = (kind: string) => kinds.find((k) => k.kind === kind);
  const sum = (key: 'revenue' | 'quantity' | 'discount' | 'cost' | 'profit') => kinds.reduce((t, k) => t + k[key], 0);
  const payments: SalesSummary['payments'] = noMoney();
  const groups: Record<MethodGroup, number> = { cash: 0, card: 0, other: 0 };
  for (const row of methods) {
    if (row.payment_method === 'credit' && !row.amount) continue;
    payments[row.payment_method] = row.amount;
    if (row.payment_method !== 'credit') groups[methodGroup(row.payment_method)] += row.amount;
  }
  const collections = await getCollections(db, range);
  const netSales = sum('revenue');
  const grossProfit = sum('profit');
  return {
    grossSales: of('sale')?.revenue ?? 0,
    saleCount: of('sale')?.refs ?? 0,
    cancelTotal: Math.abs(of('cancel')?.revenue ?? 0),
    cancelCount: of('cancel')?.refs ?? 0,
    returnTotal: Math.abs(of('return')?.revenue ?? 0),
    returnCount: of('return')?.refs ?? 0,
    netSales,
    quantity: sum('quantity'),
    discountTotal: sum('discount'),
    cost: sum('cost'),
    grossProfit,
    margin: await marginOf(db, range, netSales, grossProfit),
    purchaseTotal: purchases!.total,
    payments,
    groups,
    ...(PAYMENT_METHODS.some((m) => collections.received[m] || collections.paidBack[m]) ? { collections } : {}),
  };
}

/** Marjın paydası, kârla aynı KDV esasına göre alınır. */
async function marginOf(db: Db, range: Scope, netSales: number, profit: number): Promise<number | null> {
  let base = netSales;
  if ((await getSettings(db)).profitVat === 'excluded') {
    base = (await db.get<{ v: number }>(
      `SELECT COALESCE(SUM(f.revenue * 10000.0 / (10000 + f.vat_rate)), 0) AS v FROM sale_facts f WHERE f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')}`,
      scopeParams(range)))!.v;
  }
  return base > 0 ? (profit / base) * 100 : null;
}

export type Bucket = 'day' | 'week' | 'month';
export interface SeriesPoint {
  /** Dilimin ilk günü */
  key: Day;
  label: string;
  revenue: number;
  profit: number;
}
const bucketKey = (day: Day, bucket: Bucket): Day =>
  bucket === 'day' ? day : bucket === 'week' ? startOfWeek(day) : `${day.slice(0, 7)}-01`;
const bucketLabel = (key: Day, bucket: Bucket): string =>
  bucket === 'month' ? monthName(fromDay(key).getMonth()).slice(0, 3) : `${key.slice(8)}.${key.slice(5, 7)}`;
function bucketKeys(range: DayRange, bucket: Bucket): Day[] {
  const keys: Day[] = [];
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) {
    const key = bucketKey(day, bucket);
    if (keys[keys.length - 1] !== key) keys.push(key);
  }
  return keys;
}

/** Ciro ve kâr serisi; satışsız dilimler 0 olarak yer alır. */
export async function getSalesSeries(db: Db, range: Scope, bucket: Bucket): Promise<SeriesPoint[]> {
  const rows = await db.all<{ day: Day; revenue: number; profit: number }>(
    `SELECT f.day, SUM(f.revenue) AS revenue, SUM(${await profitSql(db)}) AS profit FROM sale_facts f WHERE f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')} GROUP BY f.day`,
    scopeParams(range));
  const points = new Map(bucketKeys(range, bucket).map((key) => [key, { key, label: bucketLabel(key, bucket), revenue: 0, profit: 0 }]));
  for (const row of rows) {
    const point = points.get(bucketKey(row.day, bucket))!;
    point.revenue += row.revenue;
    point.profit += row.profit;
  }
  return [...points.values()];
}

export interface ProductSalesRow {
  product_id: number;
  name: string;
  barcode: string | null;
  unit: string;
  category_name: string | null;
  quantity: number;
  /** Net ciro / net miktar (kuruş) */
  average_price: number;
  revenue: number;
  cost: number;
  profit: number;
}
export async function getProductSales(
  db: Db, range: Scope, options: { order?: 'revenue' | 'best' | 'worst' | 'profit'; limit?: number; includeUnsold?: boolean } = {},
): Promise<ProductSalesRow[]> {
  const order = { revenue: 'revenue DESC', best: 'quantity DESC', worst: 'quantity ASC', profit: 'profit DESC' }[options.order ?? 'revenue'];
  const rows = await db.all<Omit<ProductSalesRow, 'average_price'>>(
    `SELECT p.id AS product_id, p.name, b.barcode, p.unit, c.name AS category_name,
            COALESCE(SUM(f.quantity),0) AS quantity, COALESCE(SUM(f.revenue),0) AS revenue,
            COALESCE(SUM(f.cost),0) AS cost, COALESCE(SUM(${await profitSql(db)}),0) AS profit
       FROM products p
       ${options.includeUnsold ? 'LEFT' : ''} JOIN sale_facts f ON f.product_id = p.id AND f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')}
       LEFT JOIN product_barcodes b ON b.product_id = p.id AND b.is_primary = 1
       LEFT JOIN categories c ON c.id = p.category_id
      ${options.includeUnsold ? 'WHERE p.is_active = 1 OR f.product_id IS NOT NULL' : ''}
      GROUP BY p.id ORDER BY ${order}, p.search_name LIMIT ?`,
    [...scopeParams(range), options.limit ?? -1]);
  return rows.map((r) => ({ ...r, average_price: r.quantity > 0 ? Math.round((r.revenue * 1000) / r.quantity) : 0 }));
}

export interface CategorySalesRow {
  category_id: number | null;
  name: string;
  color: string;
  quantity: number;
  revenue: number;
  profit: number;
}
/** Ürünün bugünkü kategorisine göre gruplanır. */
export async function getCategorySales(db: Db, range: Scope): Promise<CategorySalesRow[]> {
  return db.all<CategorySalesRow>(
    `SELECT c.id AS category_id, COALESCE(c.name, 'Kategorisiz') AS name, COALESCE(c.color, '#6B7280') AS color,
            SUM(f.quantity) AS quantity, SUM(f.revenue) AS revenue, SUM(${await profitSql(db)}) AS profit
       FROM sale_facts f JOIN products p ON p.id = f.product_id LEFT JOIN categories c ON c.id = p.category_id
      WHERE f.day BETWEEN ? AND ? AND ${inBranch('f.branch_id')} GROUP BY c.id ORDER BY revenue DESC`,
    scopeParams(range));
}

export interface StockReport {
  /** Sayılar aktif ürünler içindir; değerlere pasif ürünlerin eldeki stoku da dahildir. */
  productCount: number;
  outCount: number;
  criticalCount: number;
  /** Mevcut stokun maliyet değeri (ortalama maliyet, kuruş) */
  costValue: number;
  saleValue: number;
  /** Değere dahil edilen, stoğu olan pasif ürün sayısı */
  passiveCount: number;
}
/** Şube verilirse miktar ve değer o şubenin stokuna göredir; kritik seviye her zaman işletme toplamına bakar. */
export async function getStockReport(db: Db, branchId?: number): Promise<StockReport> {
  return (await db.get<StockReport>(
    `SELECT COALESCE(SUM(is_active),0) AS productCount,
            COALESCE(SUM(is_active AND q <= 0),0) AS outCount,
            COALESCE(SUM(is_active AND stock_quantity > 0 AND minimum_stock > 0 AND stock_quantity <= minimum_stock),0) AS criticalCount,
            CAST(ROUND(COALESCE(SUM(MAX(q,0) * 1.0 * avg_cost_x100 / 100000),0)) AS INTEGER) AS costValue,
            CAST(ROUND(COALESCE(SUM(MAX(q,0) * 1.0 * COALESCE(discount_price, sale_price) / 1000),0)) AS INTEGER) AS saleValue,
            COALESCE(SUM(is_active = 0 AND q > 0),0) AS passiveCount
       FROM (SELECT p.*, CASE WHEN ? IS NULL THEN p.stock_quantity ELSE COALESCE(s.quantity, 0) END AS q
               FROM products p LEFT JOIN product_stock s ON s.product_id = p.id AND s.branch_id = ?)`,
    [branchId ?? null, branchId ?? null]))!;
}

/** Birime göre eldeki miktar, pasif ürünler dahil. İşletme genelinde ürün toplamına bakılır; bir şubenin eksiği diğerinin fazlasından düşülür. */
export const getStockByUnit = (db: Db, branchId?: number) =>
  db.all<{ unit: string; quantity: number }>(
    `SELECT p.unit, SUM(MAX(CASE WHEN ? IS NULL THEN p.stock_quantity ELSE COALESCE(s.quantity, 0) END, 0)) AS quantity
       FROM products p LEFT JOIN product_stock s ON s.product_id = p.id AND s.branch_id = ? GROUP BY p.unit`,
    [branchId ?? null, branchId ?? null]);

export interface StockSeriesPoint { key: Day; label: string; incoming: number; outgoing: number }
/** Stok değişimi: dilim başına giren ve çıkan malın maliyet değeri (farklı birimler toplanabilsin diye tutar). */
export async function getStockSeries(db: Db, range: Scope, bucket: Bucket): Promise<StockSeriesPoint[]> {
  const rows = await db.all<{ day: Day; incoming: number; outgoing: number }>(
    `SELECT day, SUM(CASE WHEN quantity > 0 THEN cost_total ELSE 0 END) AS incoming,
            SUM(CASE WHEN quantity < 0 THEN cost_total ELSE 0 END) AS outgoing
       FROM stock_movements WHERE day BETWEEN ? AND ? AND ${inBranch('branch_id')}
        AND (? IS NOT NULL OR movement_type NOT IN ('transfer_in','transfer_out')) GROUP BY day`, [...scopeParams(range), range.branchId ?? null]);
  const points = new Map(bucketKeys(range, bucket).map((key) => [key, { key, label: bucketLabel(key, bucket), incoming: 0, outgoing: 0 }]));
  for (const row of rows) {
    const point = points.get(bucketKey(row.day, bucket))!;
    point.incoming += row.incoming;
    point.outgoing += row.outgoing;
  }
  return [...points.values()];
}

export interface Dashboard {
  productCount: number;
  stockQuantity: number;
  outCount: number;
  criticalCount: number;
  /** Stok miktarına dahil pasif ürün sayısı */
  passiveCount: number;
  today: SalesSummary;
  /** Çözülmemiş mutabakat kaydı sayısı */
  unresolvedPos: number;
}
export async function getDashboard(db: Db, branchId?: number): Promise<Dashboard> {
  const today = toDay();
  const stock = await getStockReport(db, branchId);
  const total = await getStockByUnit(db, branchId);
  const pos = await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reconciliation_records WHERE is_confirmed = 0 AND match_status <> 'matched' AND ${inBranch('branch_id')}`,
    [branchId ?? null, branchId ?? null]);
  return {
    productCount: stock.productCount,
    outCount: stock.outCount,
    criticalCount: stock.criticalCount,
    passiveCount: stock.passiveCount,
    stockQuantity: total.reduce((t, r) => t + r.quantity, 0),
    today: await getSalesSummary(db, { from: today, to: today, branchId }),
    unresolvedPos: pos!.n,
  };
}
