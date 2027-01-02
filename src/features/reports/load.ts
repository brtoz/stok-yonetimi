import type { Db } from '@/db/types';
import { addDays, formatDay, formatDayShort, formatRange, fromDay, monthName, startOfWeek, timeZoneLabel, toDay, type DayRange } from '@/lib/dates';
import { costTotal, formatMoney, formatPercent, formatQty, lineTotal } from '@/lib/numbers';
import { searchKey } from '@/lib/text';
import { countUndatedBatches, dayCount, listDatedBatches, type CostedBatch } from '@/services/analysis';
import { EXPIRY_LABELS, type ExpiryStatus } from '@/services/batches';
import { getDebtAges, getReceivables, listCustomers, type CustomerRow, type DebtAges } from '@/services/customers';
import { MOVEMENT_LABELS, PAYMENT_LABELS, PAYMENT_METHODS, refundLabel, SALE_PAYMENT_METHODS, STOCK_STATUS_LABELS, stockStatus } from '@/services/domain';
import { effectivePrice, listProducts } from '@/services/products';
import { listPurchases, PAYMENT_STATE_LABELS, paymentState } from '@/services/purchases';
import {
  getCategorySales, getProductSales, getSalesSeries, getSalesSummary, getStockReport, getStockSeries,
  type Bucket, type CategorySalesRow, type ProductSalesRow, type SalesSummary, type Scope,
} from '@/services/reports';
import { listReturns } from '@/services/sales';
import { getSettings, methodNote } from '@/services/settings';

import { reportTitle, type ReportType } from './catalog';
import {
  getBranchComparison, getBranchLabel, getCancelledSales, getGroupSales, getMovementTotals, getNetOfVat, getPosDays, getPurchasedProducts, getStockByUnit, unitTotals, type BranchRow,
} from './queries';
import { sumOf, table, type ReportChart, type ReportResult, type ReportStat, type ReportTable } from './types';

export type ProductOrder = 'revenue' | 'best' | 'worst';

export const fileName = (title: string, range: DayRange) =>
  `${searchKey(title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${range.from}${range.to === range.from ? '' : `_${range.to}`}`;

const bucketFor = (range: DayRange): Bucket => (dayCount(range) <= 31 ? 'day' : dayCount(range) <= 120 ? 'week' : 'month');
const BUCKET_TITLES: Record<Bucket, string> = { day: 'Günlük', week: 'Haftalık', month: 'Aylık' };
/** Dilimin aralıkla kesişen günleri: haftalık dökümde ilk ve son hafta eksik olabilir. */
function bucketName(key: string, bucket: Bucket, range: DayRange): string {
  if (bucket === 'day') return formatDayShort(key);
  if (bucket === 'month') return `${monthName(fromDay(key).getMonth())} ${key.slice(0, 4)}`;
  const end = addDays(key, 6);
  return formatRange({ from: key < range.from ? range.from : key, to: end > range.to ? range.to : end });
}

export const totalQuantity = (products: Pick<ProductSalesRow, 'unit' | 'quantity'>[]) => unitTotals(products);

export const salesStats = (s: SalesSummary, products: Pick<ProductSalesRow, 'unit' | 'quantity'>[]): ReportStat[] => [
  { label: 'Net ciro', type: 'money', value: s.netSales, icon: 'cash-outline' },
  { label: 'Brüt kâr', type: 'money', value: s.grossProfit, icon: 'trending-up-outline', tone: s.grossProfit < 0 ? 'danger' : 'success' },
  { label: 'Satış işlemi', type: 'int', value: s.saleCount, icon: 'receipt-outline' },
  { label: 'Kâr marjı', type: 'percent', value: s.margin, icon: 'pie-chart-outline', tone: 'success' },
  { label: 'Satılan miktar', type: 'text', value: totalQuantity(products) },
  { label: 'Toplam satış', type: 'money', value: s.grossSales },
  { label: 'İptaller', type: 'money', value: -s.cancelTotal || 0 },
  { label: 'İadeler', type: 'money', value: -s.returnTotal || 0 },
  { label: 'Yapılan indirim', type: 'money', value: s.discountTotal },
  { label: 'Satılan malın maliyeti', type: 'money', value: s.cost },
  { label: 'Alışlar', type: 'money', value: s.purchaseTotal },
];

export const paymentTable = (s: SalesSummary): ReportTable =>
  table({
    title: 'Ödeme yöntemleri',
    items: SALE_PAYMENT_METHODS.filter((m) => m !== 'credit' || s.payments.credit),
    columns: [
      { label: 'Ödeme yöntemi', type: 'text', get: (m) => PAYMENT_LABELS[m], total: 'Toplam' },
      { label: 'Net tutar', type: 'money', get: (m) => s.payments[m] ?? 0, total: s.groups.cash + s.groups.card + s.groups.other + (s.payments.credit ?? 0) },
    ],
    note: `İade ve iptaller düşülmüştür.${s.payments.credit ? ' Veresiye, parası henüz alınmamış satıştır.' : ''}`,
    view: (m) => ({ key: m, title: PAYMENT_LABELS[m], value: formatMoney(s.payments[m] ?? 0) }),
  });

/** Veresiye tahsilatı; hareket yoksa ve eski arşivlerde boş liste */
export const collectionTables = ({ collections: c }: SalesSummary): ReportTable[] => (c ? [table({
  title: 'Veresiye tahsilatı',
  items: PAYMENT_METHODS.filter((m) => c.received[m] || c.paidBack[m]),
  columns: [
    { label: 'Ödeme yöntemi', type: 'text', get: (m) => PAYMENT_LABELS[m], total: 'Toplam' },
    { label: 'Tahsilat', type: 'money', get: (m) => c.received[m], total: c.receivedTotal },
    { label: 'Geri verilen', type: 'money', get: (m) => c.paidBack[m], total: c.paidBackTotal },
  ],
  note: 'Ciroya ve kâra dahil değildir; satış, yapıldığı gün sayılmıştır.',
  view: (m) => ({ key: m, title: PAYMENT_LABELS[m], value: formatMoney(c.received[m]), ...(c.paidBack[m] ? { subtitle: `Müşteriye geri verilen ${formatMoney(c.paidBack[m])}` } : {}) }),
})] : []);

export const productTable = (products: ProductSalesRow[], title = 'Ürünlere göre'): ReportTable =>
  table({
    title,
    items: products,
    columns: [
      { label: 'Ürün', type: 'text', get: (p) => p.name, total: 'Toplam' },
      { label: 'Barkod', type: 'text', get: (p) => p.barcode },
      { label: 'Miktar', type: 'qty', get: (p) => p.quantity },
      { label: 'Birim', type: 'text', get: (p) => p.unit },
      { label: 'Ort. birim fiyat', type: 'money', get: (p) => p.average_price },
      { label: 'Net satış', type: 'money', get: (p) => p.revenue, total: sumOf(products, (p) => p.revenue) },
      { label: 'Maliyet', type: 'money', get: (p) => p.cost, total: sumOf(products, (p) => p.cost) },
      { label: 'Brüt kâr', type: 'money', get: (p) => p.profit, total: sumOf(products, (p) => p.profit) },
    ],
    view: (p) => ({
      key: String(p.product_id), title: p.name, value: formatMoney(p.revenue), href: `/product/${p.product_id}`,
      subtitle: p.quantity === 0 && p.revenue === 0 ? 'Satış yok' : `${formatQty(p.quantity, p.unit)} × ${formatMoney(p.average_price)} · Maliyet ${formatMoney(p.cost)} · Kâr ${formatMoney(p.profit)}`,
    }),
  });

export const categoryTable = (categories: CategorySalesRow[]): ReportTable => {
  const total = sumOf(categories, (c) => c.revenue);
  return table({
    title: 'Kategorilere göre',
    items: categories,
    columns: [
      { label: 'Kategori', type: 'text', get: (c) => c.name, total: 'Toplam' },
      { label: 'Net satış', type: 'money', get: (c) => c.revenue, total },
      { label: 'Pay', type: 'percent', get: (c) => (total > 0 && c.revenue >= 0 ? (c.revenue / total) * 100 : null) },
      { label: 'Brüt kâr', type: 'money', get: (c) => c.profit, total: sumOf(categories, (c) => c.profit) },
    ],
    view: (c) => ({ key: String(c.category_id), title: c.name, subtitle: `Kâr ${formatMoney(c.profit)}`, value: formatMoney(c.revenue) }),
  });
};
export const categoryChart = (categories: CategorySalesRow[]): ReportChart[] =>
  categories.length ? [{ kind: 'share', title: 'Kategori dağılımı', items: categories.map((c) => ({ key: String(c.category_id), label: c.name, value: c.revenue, color: c.color })) }] : [];

const NO_SALES = { title: 'Bu dönemde satış yok', message: 'Başka bir dönem seçin ya da yeni bir satış kaydedin.' };

export interface ReportInput {
  stats: ReportStat[]; tables: ReportTable[]; charts: ReportChart[]; empty?: ReportResult['empty']; notes?: string[]; range?: string; title?: string; method?: string;
}
/** Bütün raporların ortak başlık bilgisi: işletme, şube, dönem, saat dilimi, yöntem. */
export async function reportBuilder(db: Db, title: string, range: Scope): Promise<(input: ReportInput) => ReportResult> {
  const settings = await getSettings(db);
  const branch = await getBranchLabel(db, range.branchId);
  const createdAt = Date.now();
  return (input) => ({
    charts: input.charts,
    empty: input.empty,
    doc: {
      title: input.title ?? title, businessName: settings.businessName, branch, range: input.range ?? formatRange(range), createdAt, timeZone: timeZoneLabel(fromDay(range.from).getTime()),
      methodNote: input.method ?? methodNote(settings), notes: input.notes ?? [], stats: input.stats, tables: input.tables,
      fileName: fileName(`${input.title ?? title}${range.branchId && branch ? ` ${branch}` : ''}`, range),
    },
  });
}

export async function loadReport(db: Db, type: ReportType, range: Scope, order: ProductOrder): Promise<ReportResult> {
  const settings = await getSettings(db);
  const title = reportTitle(type, range);
  const build = await reportBuilder(db, title, range);
  const { branchId } = range;
  const multi = (await getBranchLabel(db)) !== undefined;
  /** Bütün şubeler birlikteyken satırın hangi şubeye ait olduğu da yazılır. */
  const byBranch = multi && !branchId;
  const bucket = bucketFor(range);
  // Henüz gelmemiş günler grafikte ve dökümde sıfır satış gibi görünmesin.
  const elapsed: Scope = { ...range, to: range.to > toDay() && range.from <= toDay() ? toDay() : range.to };

  switch (type) {
    case 'daily': case 'weekly': case 'monthly': case 'yearly': {
      const summary = await getSalesSummary(db, range);
      const products = await getProductSales(db, range);
      const categories = await getCategorySales(db, range);
      const single = range.from === range.to;
      // Tek günün grafiği tek çubuk olurdu; önceki günlerle birlikte gösterilir.
      const chartRange: Scope = single ? { ...range, from: addDays(range.to, -6) } : elapsed;
      const series = await getSalesSeries(db, chartRange, bucket);
      const items = series.map((p) => ({ ...p, name: bucketName(p.key, bucket, range) }));
      return build({
        stats: salesStats(summary, products),
        empty: products.length ? undefined : NO_SALES,
        charts: [
          { kind: 'trend', type: 'bar', title: single ? 'Son 7 gün' : `${BUCKET_TITLES[bucket]} ciro`, label: 'Ciro', secondary: 'Kâr', points: series.map((p) => ({ key: p.key, label: p.label, value: p.revenue, secondary: p.profit })) },
          ...categoryChart(categories),
        ],
        tables: [
          paymentTable(summary),
          ...collectionTables(summary),
          categoryTable(categories),
          productTable(products),
          ...(single ? [] : [table({
            title: `${BUCKET_TITLES[bucket]} döküm`,
            items,
            columns: [
              { label: 'Dönem', type: 'text', get: (p) => p.name, total: 'Toplam' },
              { label: 'Net satış', type: 'money', get: (p) => p.revenue, total: summary.netSales },
              { label: 'Brüt kâr', type: 'money', get: (p) => p.profit, total: summary.grossProfit },
            ],
            view: (p) => ({ key: p.key, title: p.name, subtitle: `Kâr ${formatMoney(p.profit)}`, value: formatMoney(p.revenue) }),
          })]),
        ],
      });
    }

    case 'products': {
      const products = await getProductSales(db, range, { order, includeUnsold: order === 'worst' });
      const sold = products.filter((p) => p.quantity !== 0 || p.revenue !== 0);
      const byQuantity = order !== 'revenue';
      const names = { revenue: 'Ciroya göre sıralı', best: 'En çok satılan ürünler', worst: 'En az satılan ürünler' };
      return build({
        title: `${title} – ${names[order].toLocaleLowerCase('tr')}`,
        stats: [
          { label: 'Net ciro', type: 'money', value: sumOf(products, (p) => p.revenue), icon: 'cash-outline' },
          { label: 'Brüt kâr', type: 'money', value: sumOf(products, (p) => p.profit), icon: 'trending-up-outline', tone: 'success' },
          { label: 'Satılan ürün çeşidi', type: 'int', value: sold.length },
          { label: 'Satılan miktar', type: 'text', value: totalQuantity(products) },
        ],
        empty: products.length ? undefined : NO_SALES,
        notes: order === 'worst' ? ['Listeye hiç satılmayan aktif ürünler de dahildir.'] : [],
        charts: [{
          kind: 'share', title: `${names[order]} (ilk 10)`, format: byQuantity ? (v) => formatQty(v) : undefined,
          items: products.slice(0, 10).map((p) => ({ key: String(p.product_id), label: p.name, value: byQuantity ? p.quantity : p.revenue, hint: byQuantity ? p.unit : undefined })),
        }],
        tables: [productTable(products, names[order])],
      });
    }

    case 'categories': {
      const categories = await getCategorySales(db, range);
      const groups = await getGroupSales(db, range);
      return build({
        stats: [
          { label: 'Net ciro', type: 'money', value: sumOf(categories, (c) => c.revenue), icon: 'cash-outline' },
          { label: 'Brüt kâr', type: 'money', value: sumOf(categories, (c) => c.profit), icon: 'trending-up-outline', tone: 'success' },
        ],
        empty: categories.length ? undefined : NO_SALES,
        notes: ['Satışlar, ürünün bugünkü kategorisine göre gruplanır.'],
        charts: categoryChart(categories),
        tables: [categoryTable(categories), table({
          title: 'Ürün gruplarına göre',
          items: groups,
          columns: [
            { label: 'Ürün grubu', type: 'text', get: (g) => g.name, total: 'Toplam' },
            { label: 'Kategori', type: 'text', get: (g) => g.category },
            { label: 'Net satış', type: 'money', get: (g) => g.revenue, total: sumOf(groups, (g) => g.revenue) },
          ],
          view: (g) => ({ key: String(g.key), title: g.name, subtitle: g.category ?? undefined, value: formatMoney(g.revenue) }),
        })],
      });
    }

    case 'purchases': {
      const purchases = await listPurchases(db, { range, branchId, limit: -1 });
      const valid = purchases.filter((p) => p.status === 'completed');
      const products = await getPurchasedProducts(db, range);
      const suppliers = new Map<string, { key: string; label: string; value: number }>();
      for (const p of valid) {
        const key = String(p.supplier_id ?? 0);
        const entry = suppliers.get(key) ?? { key, label: p.supplier_name ?? 'Tedarikçi belirtilmemiş', value: 0 };
        entry.value += p.total_amount;
        suppliers.set(key, entry);
      }
      const total = sumOf(valid, (p) => p.total_amount);
      const paid = sumOf(valid, (p) => p.paid_amount);
      return build({
        stats: [
          { label: 'Alış tutarı', type: 'money', value: total, icon: 'cart-outline' },
          { label: 'Alış kaydı', type: 'int', value: valid.length, icon: 'document-text-outline' },
          { label: 'Ödenen', type: 'money', value: paid },
          { label: 'Kalan borç', type: 'money', value: total - paid },
          { label: 'İptal edilen alış', type: 'int', value: purchases.length - valid.length },
        ],
        empty: purchases.length ? undefined : { title: 'Bu dönemde alış yok', message: 'Başka bir dönem seçin ya da yeni bir alış kaydedin.' },
        notes: purchases.length > valid.length ? ['İptal edilen alışlar listede yer alır, toplamlara katılmaz.'] : [],
        charts: valid.length ? [{ kind: 'share', title: 'Tedarikçilere göre', items: [...suppliers.values()].sort((a, b) => b.value - a.value) }] : [],
        tables: [
          table({
            title: 'Alış kayıtları',
            items: purchases,
            columns: [
              { label: 'Tarih', type: 'day', get: (p) => p.purchase_day, total: 'Toplam' },
              { label: 'Tedarikçi', type: 'text', get: (p) => p.supplier_name },
              ...(byBranch ? [{ label: 'Şube', type: 'text' as const, get: (p: (typeof purchases)[number]) => p.branch_name }] : []),
              { label: 'Fatura no', type: 'text', get: (p) => p.invoice_number },
              { label: 'Ürünler', type: 'text', get: (p) => p.item_names },
              { label: 'Ödeme yöntemi', type: 'text', get: (p) => PAYMENT_LABELS[p.payment_method] },
              { label: 'Durum', type: 'text', get: (p) => (p.status === 'cancelled' ? 'İptal edildi' : PAYMENT_STATE_LABELS[paymentState(p)]) },
              { label: 'Tutar', type: 'money', get: (p) => p.total_amount, total },
              { label: 'Ödenen', type: 'money', get: (p) => p.paid_amount, total: paid },
            ],
            note: purchases.length > valid.length ? 'Toplam satırına iptal edilen alışlar dahil değildir.' : undefined,
            view: (p) => ({
              key: String(p.id), title: p.supplier_name ?? p.item_names, href: `/purchase/${p.id}`, value: formatMoney(p.total_amount),
              subtitle: [formatDayShort(p.purchase_day), byBranch && p.branch_name, p.invoice_number, p.status === 'cancelled' ? 'İptal edildi' : PAYMENT_STATE_LABELS[paymentState(p)]].filter(Boolean).join(' · '),
              tone: p.status === 'cancelled' ? 'neutral' : undefined,
            }),
          }),
          table({
            title: 'Alınan ürünler',
            items: products,
            columns: [
              { label: 'Ürün', type: 'text', get: (p) => p.name, total: 'Toplam' },
              { label: 'Miktar', type: 'qty', get: (p) => p.quantity },
              { label: 'Birim', type: 'text', get: (p) => p.unit },
              { label: 'Ort. alış fiyatı', type: 'money', get: (p) => Math.round((p.total * 1000) / p.quantity) },
              { label: 'Tutar', type: 'money', get: (p) => p.total, total },
            ],
            view: (p) => ({ key: String(p.product_id), title: p.name, subtitle: `${formatQty(p.quantity, p.unit)} × ${formatMoney(Math.round((p.total * 1000) / p.quantity))}`, value: formatMoney(p.total), href: `/product/${p.product_id}` }),
          }),
        ],
      });
    }

    case 'stock': {
      const report = await getStockReport(db, branchId);
      const listed = await listProducts(db, { branchId, limit: -1 });
      const quantity = (p: (typeof listed)[number]) => (branchId ? p.branch_stock : p.stock_quantity);
      // Şubede hiç bulunmayan ürün o şubenin listesini doldurmasın.
      const active = branchId ? listed.filter((p) => quantity(p) !== 0) : listed;
      // Pasif ürünün eldeki malı değere dahildir; satırlar toplamı versin diye listeye de girer.
      const products = [...active, ...(await listProducts(db, { branchId, archived: true, stock: 'in', limit: -1 }))];
      const status = (p: (typeof listed)[number]) => !p.is_active ? 'Pasif' : STOCK_STATUS_LABELS[quantity(p) <= 0 ? 'out' : stockStatus(p.stock_quantity, p.minimum_stock)];
      const series = await getStockSeries(db, elapsed, bucket);
      const movements = await getMovementTotals(db, range);
      const cost = (p: (typeof products)[number]) => costTotal(Math.max(0, quantity(p)), p.avg_cost_x100);
      const sale = (p: (typeof products)[number]) => lineTotal(Math.max(0, quantity(p)), effectivePrice(p));
      return build({
        range: `Stok: rapor anındaki durum · Hareketler: ${formatRange(range)}`,
        stats: [
          { label: 'Stokun maliyet değeri', type: 'money', value: report.costValue, icon: 'cube-outline' },
          { label: 'Stokun satış değeri', type: 'money', value: report.saleValue, icon: 'pricetag-outline', tone: 'success' },
          { label: branchId ? 'Şubede bulunan ürün çeşidi' : 'Ürün çeşidi', type: 'int', value: branchId ? report.productCount - report.outCount : report.productCount },
          { label: 'Stok miktarı', type: 'text', value: unitTotals(await getStockByUnit(db, branchId)) },
          { label: branchId ? 'Kritik stokta (işletme geneli)' : 'Kritik stokta', type: 'int', value: report.criticalCount },
          ...(branchId ? [] : [{ label: 'Tükenen', type: 'int' as const, value: report.outCount }]),
          ...(report.passiveCount ? [{ label: 'Stoku olan pasif ürün', type: 'int' as const, value: report.passiveCount }] : []),
        ],
        empty: listed.length || products.length ? undefined : { title: 'Henüz ürün yok', message: 'Ürün ekledikçe stok raporu burada oluşur.' },
        notes: ['Maliyet değeri güncel ortalama maliyetle, satış değeri geçerli satış fiyatıyla hesaplanır. Satır değerleri kuruşa yuvarlandığı için toplamdan birkaç kuruş sapabilir.',
          ...(report.passiveCount ? [`Stok değerine ve miktarına ${report.passiveCount} pasif ürün dahildir; ürün, kritik ve tükenen sayıları yalnızca aktif ürünleri sayar.`] : []),
          ...(!multi ? [] : branchId ? ['Minimum stok işletmenin toplamı için tanımlıdır; kritik durumu bütün şubelerin toplam stokuna göre belirlenir.']
            : ['Şubeler arası transferler işletmenin stokunu değiştirmediği için hareketlere katılmaz.'])],
        charts: [{ kind: 'trend', type: 'bar', title: 'Stok değişimi (maliyet değeri)', label: 'Çıkan', secondary: 'Giren', points: series.map((p) => ({ key: p.key, label: p.label, value: p.outgoing, secondary: p.incoming })) }],
        tables: [
          table({
            title: 'Hareket türleri',
            items: movements,
            columns: [
              { label: 'Hareket', type: 'text', get: (m) => MOVEMENT_LABELS[m.type], total: 'Toplam' },
              { label: 'Kayıt', type: 'int', get: (m) => m.count, total: sumOf(movements, (m) => m.count) },
              { label: 'Giren değer', type: 'money', get: (m) => m.incoming, total: sumOf(movements, (m) => m.incoming) },
              { label: 'Çıkan değer', type: 'money', get: (m) => m.outgoing, total: sumOf(movements, (m) => m.outgoing) },
            ],
            emptyText: 'Bu dönemde stok hareketi yok.',
            view: (m) => ({ key: m.type, title: MOVEMENT_LABELS[m.type], subtitle: `${m.count} kayıt`, value: `${m.incoming ? '+' : '-'}${formatMoney(m.incoming || m.outgoing)}` }),
          }),
          table({
            title: 'Ürün stokları',
            items: products,
            columns: [
              { label: 'Ürün', type: 'text', get: (p) => p.name, total: 'Toplam' },
              { label: 'Barkod', type: 'text', get: (p) => p.barcode },
              { label: 'Kategori', type: 'text', get: (p) => p.category_name },
              { label: 'Stok', type: 'qty', get: quantity },
              { label: 'Minimum', type: 'qty', get: (p) => p.minimum_stock },
              { label: 'Birim', type: 'text', get: (p) => p.unit },
              { label: 'Durum', type: 'text', get: status },
              { label: 'Maliyet değeri', type: 'money', get: cost, total: report.costValue },
              { label: 'Satış değeri', type: 'money', get: sale, total: report.saleValue },
            ],
            view: (p) => ({
              key: String(p.id), title: p.name, href: `/product/${p.id}`, value: formatMoney(cost(p)),
              subtitle: `${formatQty(quantity(p), p.unit)} · ${status(p)}`,
            }),
            emptyText: 'Bu şubede stok yok.',
          }),
        ],
      });
    }

    case 'profit': {
      const summary = await getSalesSummary(db, range);
      const products = await getProductSales(db, range, { order: 'profit' });
      const categories = (await getCategorySales(db, range)).sort((a, b) => b.profit - a.profit);
      const series = await getSalesSeries(db, elapsed, bucket);
      const bases = settings.profitVat === 'excluded' ? await getNetOfVat(db, range) : null;
      const margin = (p: ProductSalesRow) => {
        const base = bases ? (bases.get(p.product_id) ?? 0) : p.revenue;
        return base > 0 ? (p.profit / base) * 100 : null;
      };
      return build({
        stats: [
          { label: 'Brüt kâr', type: 'money', value: summary.grossProfit, icon: 'trending-up-outline', tone: summary.grossProfit < 0 ? 'danger' : 'success' },
          { label: 'Kâr marjı', type: 'percent', value: summary.margin, icon: 'pie-chart-outline', tone: 'success' },
          { label: 'Net ciro', type: 'money', value: summary.netSales },
          { label: 'Satılan malın maliyeti', type: 'money', value: summary.cost },
        ],
        empty: products.length ? undefined : NO_SALES,
        notes: ['Brüt kârdan kira, personel ve benzeri giderler düşülmez. Tekrar satılamayan iadenin maliyeti kârdan düşülür.'],
        charts: [
          { kind: 'trend', type: series.length > 1 ? 'line' : 'bar', title: 'Kâr değişimi', label: 'Kâr', points: series.map((p) => ({ key: p.key, label: p.label, value: p.profit })) },
          { kind: 'share', title: 'Kategorilere göre kâr', items: categories.map((c) => ({ key: String(c.category_id), label: c.name, value: c.profit, color: c.color })) },
        ],
        tables: [
          table({
            title: 'Ürünlere göre kâr',
            items: products,
            columns: [
              { label: 'Ürün', type: 'text', get: (p) => p.name, total: 'Toplam' },
              { label: 'Net satış', type: 'money', get: (p) => p.revenue, total: summary.netSales },
              { label: 'Maliyet', type: 'money', get: (p) => p.cost, total: summary.cost },
              { label: 'Brüt kâr', type: 'money', get: (p) => p.profit, total: summary.grossProfit },
              { label: 'Marj', type: 'percent', get: margin, total: summary.margin },
            ],
            view: (p) => ({ key: String(p.product_id), title: p.name, subtitle: `Ciro ${formatMoney(p.revenue)} · Marj ${formatPercent(margin(p))}`, value: formatMoney(p.profit), tone: p.profit < 0 ? 'danger' : undefined, href: `/product/${p.product_id}` }),
          }),
          table({
            title: `${BUCKET_TITLES[bucket]} döküm`,
            items: series,
            columns: [
              { label: 'Dönem', type: 'text', get: (p) => bucketName(p.key, bucket, range), total: 'Toplam' },
              { label: 'Net satış', type: 'money', get: (p) => p.revenue, total: summary.netSales },
              { label: 'Brüt kâr', type: 'money', get: (p) => p.profit, total: summary.grossProfit },
            ],
            view: (p) => ({ key: p.key, title: bucketName(p.key, bucket, range), subtitle: `Ciro ${formatMoney(p.revenue)}`, value: formatMoney(p.profit), tone: p.profit < 0 ? 'danger' : undefined }),
          }),
        ],
      });
    }

    case 'pos': {
      const days = await getPosDays(db, range);
      const reported = days.filter((d) => d.pos !== null);
      const app = sumOf(reported, (d) => d.app);
      const pos = sumOf(reported, (d) => d.pos ?? 0);
      // Grafikte gün tek noktadır; şubelerin satırları toplanır.
      const points = new Map<string, { app: number; pos: number }>();
      for (const d of [...reported].reverse()) {
        const point = points.get(d.day) ?? { app: 0, pos: 0 };
        points.set(d.day, { app: point.app + d.app, pos: point.pos + (d.pos ?? 0) });
      }
      return build({
        stats: [
          { label: 'POS toplamı', type: 'money', value: reported.length ? pos : null, icon: 'card-outline' },
          { label: 'Uygulama toplamı', type: 'money', value: reported.length ? app : null, icon: 'phone-portrait-outline' },
          { label: 'Genel fark (POS − uygulama)', type: 'money', value: reported.length ? pos - app : null },
          { label: 'Eşleşen işlem', type: 'int', value: sumOf(days, (d) => d.matched) },
          { label: 'Çözülmemiş kayıt', type: 'int', value: sumOf(days, (d) => d.open) },
          { label: byBranch ? 'POS raporu olmayan gün (şube bazında)' : 'POS raporu olmayan gün', type: 'int', value: days.length - reported.length },
        ],
        empty: days.length ? undefined : { title: 'Karşılaştırılacak kayıt yok', message: 'Bu dönemde POS raporu ya da kartlı satış bulunmuyor.' },
        notes: ['Yalnız kart içeren POS raporları kart tahsilatıyla, kasa raporları bütün ödemelerle karşılaştırılır. Veresiye tahsilatı dahildir; veresiye satış yalnızca rapor onu ayrıca listeliyorsa katılır. Toplamlara yalnızca raporu olan günler katılır.', ...(byBranch ? ['Her şubenin POS raporu yalnızca o şubenin satışlarıyla karşılaştırılır.'] : [])],
        charts: reported.length ? [{ kind: 'trend', type: 'bar', title: 'Uygulama ve POS', label: 'Uygulama', secondary: 'POS', points: [...points].map(([day, p]) => ({ key: day, label: `${day.slice(8)}.${day.slice(5, 7)}`, value: p.app, secondary: p.pos })) }] : [],
        tables: [table({
          title: 'Günlere göre',
          items: days,
          columns: [
            { label: 'Gün', type: 'day', get: (d) => d.day, total: 'Toplam' },
            ...(byBranch ? [{ label: 'Şube', type: 'text' as const, get: (d: (typeof days)[number]) => d.branchName }] : []),
            { label: 'Kapsam', type: 'text', get: (d) => (d.pos === null ? 'POS raporu yok' : d.coversAll ? 'Tüm ödemeler' : 'Yalnız kart') },
            { label: 'Uygulama', type: 'money', get: (d) => d.app, total: app },
            { label: 'POS', type: 'money', get: (d) => d.pos, total: pos },
            { label: 'Fark', type: 'money', get: (d) => d.difference, total: pos - app },
            { label: 'Eşleşen', type: 'int', get: (d) => d.matched, total: sumOf(days, (d) => d.matched) },
            { label: 'Çözülmemiş', type: 'int', get: (d) => d.open, total: sumOf(days, (d) => d.open) },
          ],
          note: reported.length < days.length ? 'Toplam satırına POS raporu olmayan günlerin tutarı dahil değildir.' : undefined,
          view: (d) => ({
            key: `${d.day}|${d.branchId}`, title: `${formatDay(d.day)}${byBranch ? ` · ${d.branchName}` : ''}`, href: `/pos/${d.day}?branch=${d.branchId}`,
            subtitle: d.pos === null ? `POS raporu yok · Kart ${formatMoney(d.app)}` : `Uygulama ${formatMoney(d.app)} · POS ${formatMoney(d.pos)}${d.open ? ` · ${d.open} çözülmemiş` : ''}`,
            value: d.difference === null ? undefined : d.difference === 0 ? 'Fark yok' : formatMoney(d.difference), tone: d.difference ? 'danger' : undefined,
          }),
        })],
      });
    }

    case 'returns': {
      const returns = await listReturns(db, { range, branchId });
      const cancelled = await getCancelledSales(db, range);
      const total = sumOf(returns, (r) => r.amount);
      const reasons = new Map<string, number>();
      for (const r of returns) reasons.set(r.reason ?? 'Neden belirtilmemiş', (reasons.get(r.reason ?? 'Neden belirtilmemiş') ?? 0) + r.amount);
      return build({
        stats: [
          { label: 'İade tutarı', type: 'money', value: total, icon: 'return-down-back-outline', tone: 'warning' },
          { label: 'İade işlemi', type: 'int', value: new Set(returns.map((r) => r.return_id)).size, icon: 'receipt-outline' },
          { label: 'Tekrar satılamayan iade', type: 'money', value: sumOf(returns.filter((r) => !r.restockable), (r) => r.amount) },
          { label: 'İptal edilen satış', type: 'int', value: cancelled.length },
          { label: 'İptal tutarı', type: 'money', value: sumOf(cancelled, (c) => c.total_amount) },
        ],
        empty: returns.length || cancelled.length ? undefined : { title: 'Bu dönemde iade ya da iptal yok', message: 'İade ve iptaller, yapıldıkları güne göre listelenir.' },
        notes: ['İade ve iptaller, satışın değil işlemin yapıldığı güne yazılır.'],
        charts: returns.length ? [{ kind: 'share', title: 'İade nedenleri', items: [...reasons].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ key: label, label, value, color: '#E58A16' })) }] : [],
        tables: [
          table({
            title: 'İadeler',
            items: returns,
            columns: [
              { label: 'Tarih', type: 'time', get: (r) => r.created_at, total: 'Toplam' },
              { label: 'Satış no', type: 'text', get: (r) => r.transaction_number },
              { label: 'Ürün', type: 'text', get: (r) => r.product_name },
              { label: 'Miktar', type: 'qty', get: (r) => r.quantity },
              { label: 'Birim', type: 'text', get: (r) => r.unit },
              { label: 'Tutar', type: 'money', get: (r) => r.amount, total },
              { label: 'İade yöntemi', type: 'text', get: (r) => refundLabel(r) },
              { label: 'Neden', type: 'text', get: (r) => r.reason },
              { label: 'Ürün durumu', type: 'text', get: (r) => (r.restockable ? 'Stoka döndü' : 'Satılamaz') },
            ],
            emptyText: 'Bu dönemde iade yok.',
            view: (r) => ({
              key: `${r.return_id}-${r.product_name}-${r.quantity}-${r.amount}`, title: r.product_name, href: `/sale/${r.sale_id}`, value: formatMoney(r.amount),
              subtitle: [formatDayShort(r.return_day), formatQty(r.quantity, r.unit), r.restockable ? 'Stoka döndü' : 'Satılamaz', r.reason].filter(Boolean).join(' · '),
            }),
          }),
          table({
            title: 'İptal edilen satışlar',
            items: cancelled,
            columns: [
              { label: 'İptal günü', type: 'day', get: (c) => c.cancelled_day, total: 'Toplam' },
              { label: 'Satış no', type: 'text', get: (c) => c.transaction_number },
              { label: 'Satış günü', type: 'day', get: (c) => c.sale_day },
              { label: 'Tutar', type: 'money', get: (c) => c.total_amount, total: sumOf(cancelled, (c) => c.total_amount) },
              { label: 'Neden', type: 'text', get: (c) => c.cancel_reason },
            ],
            emptyText: 'Bu dönemde iptal yok.',
            view: (c) => ({ key: String(c.id), title: c.transaction_number, subtitle: [formatDayShort(c.cancelled_day), c.cancel_reason].filter(Boolean).join(' · '), value: formatMoney(c.total_amount), href: `/sale/${c.id}` }),
          }),
        ],
      });
    }

    case 'branches': {
      const rows = await getBranchComparison(db, range);
      const share = (pick: (b: BranchRow) => number) => rows.map((b) => ({ key: String(b.id), label: b.name, value: pick(b) }));
      const total = (pick: (b: BranchRow) => number) => sumOf(rows, pick);
      return build({
        stats: [
          { label: 'Net ciro', type: 'money', value: total((b) => b.revenue), icon: 'cash-outline' },
          { label: 'Brüt kâr', type: 'money', value: total((b) => b.profit), icon: 'trending-up-outline', tone: total((b) => b.profit) < 0 ? 'danger' : 'success' },
          { label: 'Satış işlemi', type: 'int', value: total((b) => b.sales), icon: 'receipt-outline' },
          { label: 'Stokun maliyet değeri', type: 'money', value: total((b) => b.costValue), icon: 'cube-outline' },
        ],
        empty: rows.length > 1 ? undefined : { title: 'Karşılaştırılacak şube yok', message: 'İkinci bir şube veya depo eklediğinizde burada yan yana görünür.' },
        notes: ['Ciro, kâr ve satış seçilen döneme; stok değeri rapor anına aittir. İade, yapıldığı şubeye yazılır.',
          ...(rows.some((b) => b.passiveCount) ? ['Stok değerlerine pasif ürünlerin eldeki stoku da dahildir.'] : [])],
        charts: [
          { kind: 'share', title: 'Net ciro', items: share((b) => b.revenue) },
          { kind: 'share', title: 'Stokun maliyet değeri', items: share((b) => b.costValue) },
        ],
        tables: [table({
          title: 'Şubelere göre',
          items: rows,
          columns: [
            { label: 'Şube', type: 'text', get: (b) => b.name, total: 'Toplam' },
            { label: 'Net satış', type: 'money', get: (b) => b.revenue, total: total((b) => b.revenue) },
            { label: 'Brüt kâr', type: 'money', get: (b) => b.profit, total: total((b) => b.profit) },
            { label: 'Kâr marjı', type: 'percent', get: (b) => b.margin },
            { label: 'Satış işlemi', type: 'int', get: (b) => b.sales, total: total((b) => b.sales) },
            { label: 'Stok maliyet değeri', type: 'money', get: (b) => b.costValue, total: total((b) => b.costValue) },
            { label: 'Stok satış değeri', type: 'money', get: (b) => b.saleValue, total: total((b) => b.saleValue) },
          ],
          view: (b) => ({
            key: String(b.id), title: b.name, value: formatMoney(b.revenue), href: `/branch/${b.id}`,
            subtitle: `Kâr ${formatMoney(b.profit)} · Marj ${formatPercent(b.margin)}\n${formatQty(b.sales * 1000)} satış · Stok ${formatMoney(b.costValue)}${b.passiveCount ? ` (${b.passiveCount} pasif ürün dahil)` : ''}`,
          }),
        })],
      });
    }

    case 'expiry': {
      const batches = await listDatedBatches(db, branchId);
      const undated = await countUndatedBatches(db, branchId);
      const groups = EXPIRY_ORDER.map((status) => {
        const items = batches.filter((b) => b.status === status);
        return { status, items, cost: sumOf(items, (b) => b.cost) };
      }).filter((g) => g.items.length);
      const cost = (status: ExpiryStatus) => groups.find((g) => g.status === status)?.cost ?? 0;
      const remaining = (days: number) => (days < 0 ? `${-days} gün geçti` : days === 0 ? 'Bugün' : `${days} gün kaldı`);
      return build({
        range: `Rapor anındaki durum: ${formatDay(toDay())}`,
        stats: [
          { label: 'Tarihi geçen stok (maliyet)', type: 'money', value: cost('expired'), icon: 'alert-circle-outline', tone: 'danger' },
          { label: 'Bugün dolan ve yaklaşan (maliyet)', type: 'money', value: cost('today') + cost('soon'), icon: 'time-outline', tone: 'warning' },
          { label: 'SKT girilmiş parti', type: 'int', value: batches.length },
          { label: 'SKT takipli, tarihi girilmemiş parti', type: 'int', value: undated },
        ],
        empty: batches.length || undated ? undefined : { title: 'SKT girilmiş stok yok', message: 'Alış veya stok girişinde son kullanma tarihi yazdığınız partiler burada listelenir.' },
        notes: [
          'Tarihi geçmiş: son kullanma günü dün veya daha önce. Yaklaşan: ürünün, yoksa ayarların uyarı süresi içinde dolacak.',
          settings.costMethod === 'fifo' ? 'Maliyet, partinin alış maliyetidir.' : 'Maliyet, ürünün güncel ortalama maliyetidir.',
        ],
        charts: groups.length ? [{ kind: 'share', title: 'Duruma göre maliyet', items: groups.map((g) => ({ key: g.status, label: `${EXPIRY_LABELS[g.status]} (${g.items.length} parti)`, value: g.cost, color: EXPIRY_COLORS[g.status] })) }] : [],
        tables: groups.map((g) => table({
          title: EXPIRY_LABELS[g.status],
          items: g.items,
          columns: [
            { label: 'Ürün', type: 'text', get: (b) => b.product_name, total: 'Toplam' },
            { label: 'Parti no', type: 'text', get: (b) => b.batch_number },
            { label: 'SKT', type: 'day', get: (b) => b.expiry_date },
            { label: 'Kalan gün', type: 'int', get: (b) => b.days },
            ...(byBranch ? [{ label: 'Şube', type: 'text' as const, get: (b: CostedBatch) => b.branch_name }] : []),
            { label: 'Miktar', type: 'qty', get: (b) => b.remaining },
            { label: 'Birim', type: 'text', get: (b) => b.unit },
            { label: 'Maliyet', type: 'money', get: (b) => b.cost, total: g.cost },
          ],
          view: (b) => ({
            key: String(b.id), title: b.product_name, value: formatMoney(b.cost), href: `/product/${b.product_id}`, tone: g.status === 'expired' ? 'danger' : undefined,
            subtitle: [`${formatDayShort(b.expiry_date!)} · ${remaining(b.days)}`, [formatQty(b.remaining, b.unit), b.batch_number && `Parti no ${b.batch_number}`, byBranch && b.branch_name].filter(Boolean).join(' · ')].join('\n'),
          }),
        })),
      });
    }

    case 'receivables': {
      const today = toDay();
      const totals = await getReceivables(db);
      const debtors = await listCustomers(db, { filter: 'debt', sort: 'balance' });
      const creditors = (await listCustomers(db, { filter: 'credit', sort: 'balance' })).reverse();
      const ages = await getDebtAges(db, today);
      const age = (c: CustomerRow, i: number) => ages.get(c.id)?.[i] ?? 0;
      const sums = AGES.map((_, i) => sumOf(debtors, (c) => age(c, i)));
      // Bakiye işletme genelindedir ve rapor anına aittir; şube ve dönem süzgeci uygulanmaz.
      const receivables = await reportBuilder(db, title, { from: today, to: today });
      return receivables({
        range: `Rapor anındaki durum: ${formatDay(today)}`,
        stats: [
          { label: 'Toplam alacak', type: 'money', value: totals.debt, icon: 'book-outline' },
          { label: 'Borçlu müşteri', type: 'int', value: totals.debtors, icon: 'people-outline' },
          { label: '90 günden eski alacak', type: 'money', value: sums[3] },
          { label: 'Veresiye sınırını aşan müşteri', type: 'int', value: totals.overLimit },
          { label: 'Ödeme sözünün günü geçen müşteri', type: 'int', value: totals.promisePassed },
          { label: 'Müşterilerin dükkândan alacağı', type: 'money', value: totals.credit },
        ],
        empty: debtors.length || creditors.length ? undefined : { title: 'Açık veresiye yok', message: 'Borcu ya da alacağı olan müşteriler burada listelenir.' },
        method: 'Ödemeler en eski borcu önce kapatır; borcun yaşı kalan kısmın yazıldığı güne göre hesaplanır.',
        charts: debtors.length ? [{ kind: 'share', title: 'Borcun yaşı', items: AGES.map((a, i) => ({ key: a.label, label: a.label, value: sums[i], color: a.color })) }] : [],
        tables: [
          table({
            title: 'Borçlu müşteriler',
            items: debtors,
            columns: [
              { label: 'Müşteri', type: 'text', get: (c) => c.name, total: 'Toplam' },
              { label: 'Borç', type: 'money', get: (c) => c.balance, total: totals.debt },
              ...AGES.map((a, i) => ({ label: a.label, type: 'money' as const, get: (c: CustomerRow) => age(c, i), total: sums[i] })),
              { label: 'En eski borç', type: 'day', get: (c) => c.oldest_debt_day },
              { label: 'Ödeme sözü', type: 'day', get: (c) => c.promised_day },
            ],
            emptyText: 'Borcu olan müşteri yok.',
            view: (c) => ({
              key: String(c.id), title: c.name, value: formatMoney(c.balance), href: `/customer/${c.id}`, tone: age(c, 3) ? 'danger' : undefined,
              subtitle: [agesText(ages.get(c.id)), c.promised_day && `Ödeme sözü ${formatDayShort(c.promised_day)}`].filter(Boolean).join('\n'),
            }),
          }),
          ...(creditors.length ? [table({
            title: 'Alacaklı müşteriler',
            items: creditors,
            columns: [
              { label: 'Müşteri', type: 'text', get: (c) => c.name, total: 'Toplam' },
              { label: 'Alacağı', type: 'money', get: (c) => -c.balance, total: totals.credit },
            ],
            note: 'Borcundan fazla ödeme yapmış ya da ödediği ürünü iade etmiş müşterilerdir.',
            view: (c) => ({ key: String(c.id), title: c.name, value: formatMoney(-c.balance), href: `/customer/${c.id}` }),
          })] : []),
        ],
      });
    }
  }
}
const AGES = [{ label: '0-30 gün', color: '#16A34A' }, { label: '31-60 gün', color: '#F2B45C' }, { label: '61-90 gün', color: '#E58A16' }, { label: '90 günden eski', color: '#DC2626' }];
const agesText = (ages: DebtAges | undefined) => AGES.flatMap((a, i) => (ages?.[i] ? `${a.label}: ${formatMoney(ages[i])}` : [])).join(' · ');
const EXPIRY_ORDER: ExpiryStatus[] = ['expired', 'today', 'soon', 'ok'];
const EXPIRY_COLORS: Record<ExpiryStatus, string> = { expired: '#DC2626', today: '#E58A16', soon: '#F2B45C', ok: '#16A34A' };

/** Ana sayfa grafiği: son 7 gün, 8 hafta ya da 12 ay */
export function trendRange(bucket: Bucket, today: string): DayRange {
  if (bucket === 'day') return { from: addDays(today, -6), to: today };
  if (bucket === 'week') return { from: addDays(startOfWeek(today), -49), to: today };
  const [y, m] = today.split('-').map(Number);
  return { from: `${m === 12 ? y : y - 1}-${String((m % 12) + 1).padStart(2, '0')}-01`, to: today };
}
