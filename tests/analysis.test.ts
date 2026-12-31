import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { ANALYSIS_TYPES } from '@/features/analysis/catalog';
import { loadAnalysis, type AnalysisOptions } from '@/features/analysis/load';
import { toCsv } from '@/lib/export/csv';
import { toXlsx } from '@/lib/export/xlsxWrite';
import {
  changeOf, classifyAbc, comparePeriods, comparisonRanges, getAbc, getBusyTimes, getLosses, getPairs, getReorder, getSlowStock, getStockHistory, getTurnover, listDatedBatches, suggestOrder, turnoverOf,
} from '@/services/analysis';
import { saveBranch, transferStock } from '@/services/branches';
import { createPurchase } from '@/services/purchases';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, saveStockCount } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-12-01');
  db = await testDb();
});
afterEach(() => { vi.useRealTimers(); });

/** Yerel gün ve saate gider */
const at = (day: string, time = '12:00') => vi.setSystemTime(new Date(`${day}T${time}:00`));
const sell = (lines: [id: number, quantity: number, price: number][], branchId?: number) =>
  createSale(db, {
    branchId, items: lines.map(([productId, quantity, unitPrice]) => ({ productId, quantity, unitPrice })),
    payments: [{ method: 'cash', amount: lines.reduce((t, [, q, p]) => t + (q * p) / 1000, 0) }],
  });
const giveBack = async (saleId: number, quantity: number, restockable: boolean) =>
  createReturn(db, { saleId, items: [{ saleItemId: (await getSaleItems(db, saleId))[0].id, quantity, restockable }], refundMethod: 'cash' });
const december = { from: '2026-12-01', to: '2026-12-31' };

describe('ABC', () => {
  const row = (product_id: number, revenue: number, profit = 0) => ({ product_id, name: String(product_id), barcode: null, unit: 'adet', category_name: null, quantity: 1000, average_price: 0, revenue, cost: 0, profit });
  it('sınıf, kendinden öncekilerin payına göre verilir', () => {
    // Toplam 100: önceki pay 0, 50, 79, 90, 95
    expect(classifyAbc([row(1, 50), row(2, 29), row(3, 11), row(4, 5), row(5, 5)], 'revenue').map((r) => r.class)).toEqual(['A', 'A', 'A', 'B', 'C']);
    // %80'i tam dolduran ürünlerden sonraki B'dir
    expect(classifyAbc([row(1, 60), row(2, 20), row(3, 15), row(4, 5)], 'revenue').map((r) => r.class)).toEqual(['A', 'A', 'B', 'C']);
  });
  it('zarar eden ürün paya katılmaz; tek ürün A, boş liste boş', () => {
    const rows = classifyAbc([row(1, 0, 300), row(2, 0, -100), row(3, 0, 100)], 'profit');
    expect(rows.map((r) => [r.product_id, r.class, r.share, r.cumulative])).toEqual([[1, 'A', 75, 75], [3, 'A', 25, 100], [2, 'C', null, null]]);
    expect(classifyAbc([row(1, 0, -5)], 'profit')[0]).toMatchObject({ class: 'C', share: null });
    expect(classifyAbc([], 'revenue')).toEqual([]);
  });
  it('iptal ve iade düşülür', async () => {
    const a = await addProduct(db, { name: 'A', initialStock: 10_000 });
    const b = await addProduct(db, { name: 'B', initialStock: 10_000 });
    await sell([[a, 2000, 1000]]);
    await cancelSale(db, await sell([[a, 5000, 1000]]));
    await giveBack(await sell([[b, 4000, 1000]]), 1000, true);
    expect((await getAbc(db, december, 'revenue')).map((r) => [r.name, r.value])).toEqual([['B', 3000], ['A', 2000]]);
  });
});

describe('geçmiş stok', () => {
  it('gün sonu stokları ve stokta olunan günler', async () => {
    const id = await addProduct(db, {});
    at('2026-12-03'); await adjustStock(db, { productId: id, type: 'manual_in', quantity: 4000 });
    at('2026-12-05'); await sell([[id, 4000, 1000]]);
    at('2026-12-08'); await adjustStock(db, { productId: id, type: 'manual_in', quantity: 1000 });
    at('2026-12-12');
    // Gün sonu: 1-2: 0, 3-4: 4, 5-7: 0, 8-10: 1  → 8 + 3 = 11; stokta: 3, 4, 5, 8, 9, 10
    expect((await getStockHistory(db, { from: '2026-12-01', to: '2026-12-10' })).get(id)).toEqual({ stockDays: 11_000, availableDays: 6 });
    // Hareketsiz iç aralık
    expect((await getStockHistory(db, { from: '2026-12-09', to: '2026-12-10' })).get(id)).toEqual({ stockDays: 2000, availableDays: 2 });
    expect((await getStockHistory(db, { from: '2026-12-06', to: '2026-12-07' })).get(id)).toEqual({ stockDays: 0, availableDays: 0 });
  });
  it('transfer toplamı değiştirmez, şubeyi değiştirir', async () => {
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    const id = await addProduct(db, { initialStock: 3000 });
    at('2026-12-03'); await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 3000 }] });
    at('2026-12-04');
    const history = async (branchId?: number) => (await getStockHistory(db, { from: '2026-12-01', to: '2026-12-04', branchId })).get(id);
    expect(await history()).toEqual({ stockDays: 12_000, availableDays: 4 });
    expect(await history(1)).toEqual({ stockDays: 6000, availableDays: 3 });
    expect(await history(depot)).toEqual({ stockDays: 6000, availableDays: 2 });
  });
});

describe('sipariş önerisi', () => {
  const base = { sold: 10_000, availableDays: 10, targetDays: 14, stock: 5000, minimum: 0, maximum: null, unit: 'adet' };
  it('hedef = günlük satış × gün + minimum', () => {
    expect(suggestOrder(base)).toEqual({ quantity: 9000, capped: false });
    expect(suggestOrder({ ...base, minimum: 3000 })).toEqual({ quantity: 12_000, capped: false });
    // 10/30 × 7 = 2,33 → 3 adet; kg'da 2,4
    expect(suggestOrder({ ...base, availableDays: 30, targetDays: 7, stock: 0 }).quantity).toBe(3000);
    expect(suggestOrder({ ...base, availableDays: 30, targetDays: 7, stock: 0, unit: 'kg' }).quantity).toBe(2400);
    // 3 adet / 3 gün × 14 = tam 14; kayan nokta bir fazla önermez
    expect(suggestOrder({ ...base, sold: 3000, availableDays: 3, stock: 0 }).quantity).toBe(14_000);
  });
  it('maksimum aşılmaz; sıfıra bölme yok; eksi stok tamamlanır', () => {
    expect(suggestOrder({ ...base, maximum: 8000 })).toEqual({ quantity: 3000, capped: true });
    expect(suggestOrder({ ...base, maximum: 4000 })).toEqual({ quantity: 0, capped: true });
    expect(suggestOrder({ ...base, sold: 0, availableDays: 0 })).toEqual({ quantity: 0, capped: false });
    expect(suggestOrder({ ...base, sold: 0, minimum: 8000 }).quantity).toBe(3000);
    expect(suggestOrder({ ...base, stock: -2000 }).quantity).toBe(16_000);
  });
  it('ortalama yalnızca stokta olunan günlere bölünür; bugün, iptal ve iade sayılmaz', async () => {
    // Pencere 1-10 Aralık; ürün 6 Aralık'ta geldi → 5 gün
    const id = await addProduct(db, { name: 'Yeni', purchasePrice: 200 });
    at('2026-12-06'); await adjustStock(db, { productId: id, type: 'manual_in', quantity: 30_000 });
    at('2026-12-07'); await sell([[id, 8000, 1000]]);
    at('2026-12-08'); await cancelSale(db, await sell([[id, 5000, 1000]]));
    at('2026-12-09'); await giveBack(await sell([[id, 4000, 1000]]), 2000, true);
    at('2026-12-11'); await sell([[id, 10_000, 1000]]);
    const [row] = await getReorder(db, { window: 10, targetDays: 14 });
    // Net 8 + 2 = 10 adet / 5 gün = günde 2; stok 30 − 8 − 2 − 10 = 10 → 5 gün; 14 × 2 − 10 = 18
    expect(row).toMatchObject({ sold: 10_000, availableDays: 5, dailyRate: 2000, stock: 10_000, coverDays: 5, suggested: 18_000, cost: 3600 });
  });
  it('tarihi geçmiş mal satılabilir stok sayılmaz; hiç stokta olmayan ürünün hızı yoktur', async () => {
    const id = await addProduct(db, { name: 'Süt' });
    await addProduct(db, { name: 'Yok' });
    await createPurchase(db, { items: [{ productId: id, quantity: 5000, unitPrice: 100, expiryDate: '2026-12-02' }, { productId: id, quantity: 5000, unitPrice: 100, expiryDate: '2026-12-30' }], paymentMethod: 'cash', paidAmount: 0 });
    await sell([[id, 2000, 1000]]);
    at('2026-12-05');
    const [milk, none] = await getReorder(db, { window: 10, targetDays: 7 });
    // 4 günde 2 adet: günde 0,5 → 7 günde 3,5; satılabilir stok 5
    expect(milk).toMatchObject({ stock: 5000, expired: 3000, availableDays: 4, dailyRate: 500, coverDays: 10, suggested: 0 });
    expect(none).toMatchObject({ dailyRate: null, coverDays: null, suggested: 0 });
  });
  it('şubede minimum uygulanmaz, diğer şubenin stoku söylenir', async () => {
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    const id = await addProduct(db, { initialStock: 10_000, minimumStock: 20_000 });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 7000 }] });
    await sell([[id, 1000, 1000]]);
    at('2026-12-02');
    // Bir günde 1 adet, hedef 7: şube 7 − 2 = 5; işletme 7 + 20 − 9 = 18
    expect((await getReorder(db, { window: 5, targetDays: 7, branchId: 1 }))[0]).toMatchObject({ stock: 2000, elsewhere: 7000, suggested: 5000 });
    expect((await getReorder(db, { window: 5, targetDays: 7 }))[0]).toMatchObject({ stock: 9000, elsewhere: 0, suggested: 18_000 });
  });
});

it('hareketsiz stok: süre boyunca stokta olmayan ürün yargılanmaz; iptal satış sayılmaz', async () => {
  const [idle, sold, fresh, cancelled] = [
    await addProduct(db, { name: 'Duran', initialStock: 3000, purchasePrice: 1000 }), await addProduct(db, { name: 'Satılan', initialStock: 3000, purchasePrice: 1000 }),
    await addProduct(db, { name: 'Yeni' }), await addProduct(db, { name: 'İptalli', initialStock: 1000, purchasePrice: 5000 }),
  ];
  await sell([[idle, 1000, 1000]]);
  at('2026-12-22'); await sell([[sold, 1000, 1000]]); await cancelSale(db, await sell([[cancelled, 1000, 1000]]));
  at('2026-12-25'); await adjustStock(db, { productId: fresh, type: 'manual_in', quantity: 1000, unitCost: 700 });
  at('2026-12-31');
  const { rows, undecided, stockCost } = await getSlowStock(db, { days: 10 });
  // 22-31 Aralık: 22'sindeki satış süreye girer
  expect(rows.map((r) => [r.name, r.cost, r.lastSale, r.idleDays])).toEqual([['İptalli', 5000, null, null], ['Duran', 2000, '2026-12-01', 30]]);
  expect(undecided).toBe(1);
  expect(stockCost).toBe(5000 + 2000 + 2000 + 700);
  expect((await getSlowStock(db, { days: 9 })).rows.map((r) => r.name)).toContain('Satılan');
});

it('devir hızı ve stokta kalma', async () => {
  expect(turnoverOf(0, 5, 10)).toEqual({ turnover: null, daysInStock: null });
  expect(turnoverOf(5, 0, 10)).toEqual({ turnover: null, daysInStock: null });
  const a = await addProduct(db, { name: 'A', purchasePrice: 1000, initialStock: 10_000 });
  await addProduct(db, { name: 'B', purchasePrice: 500, initialStock: 4000 });
  at('2026-12-06'); await sell([[a, 6000, 2000]]);
  at('2026-12-07'); await cancelSale(db, await sell([[a, 1000, 2000]]));
  at('2026-12-10');
  const { rows, total, averageCost } = await getTurnover(db, { from: '2026-12-01', to: '2026-12-10' });
  // A: 5 gün × 10 + 5 gün × 4 = 70 → ort. 7; 6/7 kez; 70/6 gün. B: 40 → satış yok
  expect(rows.map((r) => [r.name, r.averageStock, r.averageCost, r.turnover, r.daysInStock])).toEqual([['B', 4000, 2000, null, null], ['A', 7000, 7000, 60 / 70, 70 / 6]]);
  // Toplam: satılan 6 × ₺10; stok günü 70 × 10 + 40 × 5 = 900
  expect(total).toEqual({ turnover: 600 / 900, daysInStock: 15 });
  expect(averageCost).toBe(9000);
});

it('yoğun saat ve günler: iptal sayılmaz, ilk satıştan önceki günler ortalamaya katılmaz', async () => {
  const id = await addProduct(db, { initialStock: 50_000 });
  // 14 Aralık 2026 pazartesi
  at('2026-12-14', '09:59'); await sell([[id, 1000, 1000]]);
  at('2026-12-14', '10:00'); await sell([[id, 2000, 1000]]);
  at('2026-12-21', '10:30'); await giveBack(await sell([[id, 1000, 1000]]), 1000, true);
  at('2026-12-22', '10:45'); await cancelSale(db, await sell([[id, 1000, 1000]]));
  at('2026-12-27', '23:00');
  const busy = await getBusyTimes(db, { from: '2026-12-01', to: '2026-12-27' });
  expect(busy).toMatchObject({ from: '2026-12-14', count: 3, total: 4000 });
  expect(busy.hours.filter((h) => h.count)).toEqual([{ hour: 9, count: 1, total: 1000 }, { hour: 10, count: 2, total: 3000 }]);
  expect(busy.weekdays[0]).toEqual({ weekday: 0, days: 2, count: 3, total: 4000 });
  expect(busy.weekdays.slice(1).every((d) => d.days === 2 && d.count === 0)).toBe(true);
});

describe('dönem karşılaştırması', () => {
  it('önceki eşit dönem; süren dönemde aynı uzunluktaki baş kısım', () => {
    expect(comparisonRanges({ from: '2026-12-01', to: '2026-12-31' }, '2026-12-31')).toEqual({ current: december, previous: { from: '2026-10-31', to: '2026-11-30' }, partial: false });
    // Pazartesi-çarşamba, önceki haftanın pazartesi-çarşambasıyla
    expect(comparisonRanges({ from: '2026-12-14', to: '2026-12-20' }, '2026-12-16')).toEqual({ current: { from: '2026-12-14', to: '2026-12-16' }, previous: { from: '2026-12-07', to: '2026-12-09' }, partial: true });
    expect(comparisonRanges({ from: '2026-12-31', to: '2026-12-31' }, '2026-12-31').previous).toEqual({ from: '2026-12-30', to: '2026-12-30' });
    expect([changeOf(150, 100), changeOf(5, 0), changeOf(5, -10), changeOf(0, 100)]).toEqual([50, null, null, -100]);
  });
  it('ciro, kâr, satış sayısı, sepet ve ürün farkları', async () => {
    const a = await addProduct(db, { name: 'A', purchasePrice: 500, initialStock: 50_000 });
    const b = await addProduct(db, { name: 'B', purchasePrice: 500, initialStock: 50_000 });
    at('2026-12-05'); await sell([[a, 4000, 1000]]);
    at('2026-12-12'); await sell([[a, 1000, 1000], [b, 2000, 1000]]);
    const returned = await sell([[b, 3000, 1000]]);
    await giveBack(returned, 1000, true);
    await cancelSale(db, await sell([[b, 9000, 1000]]));
    const r = await comparePeriods(db, { from: '2026-12-08', to: '2026-12-14' }, { from: '2026-12-01', to: '2026-12-07' });
    expect(r.previous).toEqual({ revenue: 4000, profit: 2000, purchases: 0, returns: 0, count: 1, basket: 4000, products: 1 });
    // Ciro 3000 + 3000 − 1000; sepet (3000 + 3000) / 2
    expect(r.current).toEqual({ revenue: 5000, profit: 2500, purchases: 0, returns: 1000, count: 2, basket: 3000, products: 2 });
    expect([r.risers, r.fallers].map((l) => l.map((p) => [p.name, p.difference]))).toEqual([[['B', 4000]], [['A', -3000]]]);
    expect((await comparePeriods(db, { from: '2026-11-08', to: '2026-11-09' }, { from: '2026-11-06', to: '2026-11-07' })).current).toMatchObject({ basket: null, count: 0 });
  });
});

it('kayıplar: fire, sayım eksiği, satılamayan iade; fazla düşülmez, transfer ve manuel çıkış sayılmaz', async () => {
  const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
  const id = await addProduct(db, { purchasePrice: 100, initialStock: 50_000 });
  await adjustStock(db, { productId: id, type: 'waste', quantity: 3000 });
  await adjustStock(db, { productId: id, type: 'manual_out', quantity: 1000 });
  await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 10_000 }] });
  await adjustStock(db, { productId: id, type: 'waste', quantity: 1000, branchId: depot });
  await saveStockCount(db, { lines: [{ productId: id, systemQuantity: 36_000, countedQuantity: 34_000 }] });
  await saveStockCount(db, { lines: [{ productId: id, systemQuantity: 34_000, countedQuantity: 35_000 }] });
  const sale = await sell([[id, 5000, 1000]]);
  await giveBack(sale, 1000, false);
  await giveBack(sale, 2000, true);
  const losses = async (branchId?: number) => { const r = await getLosses(db, { ...december, branchId }); return [Object.fromEntries(r.rows.map((x) => [x.kind, [x.quantity, x.cost]])), r.surplus]; };
  expect(await losses()).toEqual([{ waste: [4000, 400], count_shortage: [2000, 200], return: [1000, 100] }, 100]);
  expect(await losses(depot)).toEqual([{ waste: [1000, 100] }, 0]);
});

it('tarihli partinin maliyeti seçilen yönteme göredir', async () => {
  const id = await addProduct(db, {});
  await createPurchase(db, { items: [{ productId: id, quantity: 1000, unitPrice: 100, expiryDate: '2026-11-30' }, { productId: id, quantity: 1000, unitPrice: 300, expiryDate: '2027-06-30' }], paymentMethod: 'cash', paidAmount: 0 });
  const costs = async () => (await listDatedBatches(db)).map((b) => [b.status, b.cost]);
  expect(await costs()).toEqual([['expired', 200], ['ok', 200]]);
  await updateSettings(db, { costMethod: 'fifo' });
  expect((await costs()).map(([s]) => s)).toEqual(['expired', 'ok']);
});

it('birlikte satılanlar: en az üç ortak satış, iptal ve tam iade sayılmaz', async () => {
  const [a, b, c] = [await addProduct(db, { name: 'A', initialStock: 90_000 }), await addProduct(db, { name: 'B', initialStock: 90_000 }), await addProduct(db, { name: 'C', initialStock: 90_000 })];
  for (let i = 0; i < 3; i++) await sell([[a, 1000, 100], [b, 1000, 100]]);
  // A iki satırda: çift bir kez sayılır
  await sell([[a, 1000, 100], [a, 1000, 200], [b, 1000, 100]]);
  for (let i = 0; i < 2; i++) await sell([[a, 1000, 100], [c, 1000, 100]]);
  await cancelSale(db, await sell([[a, 1000, 100], [c, 1000, 100]]));
  await giveBack(await sell([[a, 1000, 100], [c, 1000, 100]]), 1000, true);
  await sell([[a, 1000, 100]]);
  // Sepetler: 4 AB, 2 AC, 1 C (A'sı iade), 1 A → 8 sepet; A 7, B 4, C 3
  const pairs = await getPairs(db, december);
  expect(pairs).toMatchObject({ baskets: 8, multi: 6, pairCount: 1 });
  expect(pairs.rows).toEqual([{ a: { id: b, name: 'B', baskets: 4 }, b: { id: a, name: 'A', baskets: 7 }, count: 4, support: 50, confidence: 100, lift: 32 / 28 }]);
});

describe('ekran ve dışa aktarım', () => {
  const options: AnalysisOptions = { range: december, metric: 'revenue', window: 30, targetDays: 14, idleDays: 15 };
  it('boş veritabanında her analiz boş durum verir', async () => {
    for (const type of ANALYSIS_TYPES) expect((await loadAnalysis(db, type, options)).empty, type).toBeDefined();
  });
  it('dolu veride toplamlar satırlarla tutar, NaN ve sonsuz yazılmaz', async () => {
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    const [a, b] = [await addProduct(db, { name: 'A', initialStock: 40_000, minimumStock: 50_000 }), await addProduct(db, { name: 'B', unit: 'kg', initialStock: 40_000 })];
    await addProduct(db, { name: 'Duran', initialStock: 5000 });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: a, quantity: 5000 }] });
    await createPurchase(db, { items: [{ productId: b, quantity: 1000, unitPrice: 100, expiryDate: '2026-12-02' }], paymentMethod: 'cash', paidAmount: 0 });
    for (const day of ['2026-12-03', '2026-12-10', '2026-12-20']) { at(day); await sell([[a, 2000, 3000], [b, 250, 4000]]); }
    await adjustStock(db, { productId: a, type: 'waste', quantity: 1000 });
    at('2026-12-31');
    for (const branchId of [undefined, 1, depot]) for (const type of ANALYSIS_TYPES) for (const metric of ['revenue', 'profit'] as const) {
      const r = await loadAnalysis(db, type, { ...options, metric, branchId });
      if (!branchId) expect(r.empty, type).toBeUndefined();
      const text = `${toCsv(r.doc)}${JSON.stringify([r.doc.tables.map((t) => t.view), r.charts, r.definition])}`;
      expect(text, type).not.toMatch(/NaN|Infinity|undefined/);
      expect(toXlsx(r.doc).length).toBeGreaterThan(0);
      expect(r.doc.branch).toBe(branchId === 1 ? 'Merkez' : branchId ? 'Depo' : 'Tüm şubeler');
      for (const t of r.doc.tables) {
        expect(new Set(t.view.map((v) => v.key)).size).toBe(t.view.length);
        t.columns.forEach((c, i) => { if (c.type === 'money' && t.total?.[i] != null) expect(t.rows.reduce((s, row) => s + Number(row[i]), 0), `${type}/${t.title}/${c.label}`).toBe(t.total[i]); });
      }
    }
  });
});
