import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { deleteCategory, listCategories, saveCategory } from '@/services/categories';
import { buildDayEnd, closeDay, listClosings } from '@/services/dayEnd';
import { findByBarcode, getProduct, listPriceHistory, listProducts, PRODUCT_SORTS, updateProduct, type ProductSort } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchase, payPurchase, paymentState } from '@/services/purchases';
import { getCategorySales, getDashboard, getProductSales, getSalesSeries, getSalesSummary, getStockReport, getStockSeries } from '@/services/reports';
import { cancelSale, createReturn, createSale, getSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, listMovements, saveStockCount, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
const today = { from: '2026-12-31', to: '2026-12-31' };
const stockOf = async (id: number) => (await getProduct(db, id))!.stock_quantity;
const cash = (amount: number) => [{ method: 'cash' as const, amount }];
const buy = (productId: number, quantity: number, unitPrice: number) =>
  createPurchase(db, { items: [{ productId, quantity, unitPrice }], paymentMethod: 'cash' });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T12:00:00+03:00') });
  db = await testDb();
});
afterEach(async () => {
  expect(await verifyStockIntegrity(db)).toEqual([]);
  vi.useRealTimers();
});

describe('GDD örnek akışı', () => {
  it('50 adet alış, 3 adet satış', async () => {
    const id = await addProduct(db);
    await buy(id, 50_000, 2000);
    expect(await stockOf(id)).toBe(50_000);
    const saleId = await createSale(db, { items: [{ productId: id, quantity: 3000, unitPrice: 3000 }], payments: cash(9000) });
    expect(await stockOf(id)).toBe(47_000);
    expect((await getSale(db, saleId))!.transaction_number).toBe('S20261231-0001');
    const s = await getSalesSummary(db, today);
    expect(s).toMatchObject({ netSales: 9000, saleCount: 1, quantity: 3000, cost: 6000, grossProfit: 3000, purchaseTotal: 100_000, groups: { cash: 9000, card: 0, other: 0 } });
  });
});

describe('maliyet', () => {
  it('ağırlıklı ortalama', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await buy(id, 10_000, 3000);
    expect((await getProduct(db, id))!.avg_cost_x100).toBe(250_000);
    const sale = await createSale(db, { items: [{ productId: id, quantity: 12_000, unitPrice: 5000 }], payments: cash(60_000) });
    expect((await getSaleItems(db, sale))[0].cost_total).toBe(30_000);
  });
  it('FIFO partileri sırayla tüketir', async () => {
    await updateSettings(db, { costMethod: 'fifo' });
    const id = await addProduct(db, { initialStock: 10_000 });
    await buy(id, 10_000, 3000);
    const sale = await createSale(db, { items: [{ productId: id, quantity: 12_000, unitPrice: 5000 }], payments: cash(60_000) });
    expect((await getSaleItems(db, sale))[0].cost_total).toBe(10 * 2000 + 2 * 3000);
  });
  it('satıştan sonra gelen alış geçmiş kârı değiştirmez', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: 3000 }], payments: cash(3000) });
    await buy(id, 10_000, 2900);
    expect((await getSalesSummary(db, today)).grossProfit).toBe(1000);
    expect((await listPriceHistory(db, id)).filter((h) => h.kind === 'purchase').map((h) => [h.old_price, h.new_price])).toEqual([[2000, 2900], [null, 2000]]);
  });
  it('KDV hariç kâr', async () => {
    await updateSettings(db, { profitVat: 'excluded' });
    const id = await addProduct(db, { initialStock: 10_000, purchasePrice: 1200, salePrice: 2400 });
    await createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: 2400 }], payments: cash(2400) });
    const s = await getSalesSummary(db, today);
    expect(s.grossProfit).toBe(1000);
    expect(s.margin).toBeCloseTo(50);
  });
});

describe('satış kuralları', () => {
  it('yetersiz stokta hiçbir iz bırakmaz', async () => {
    const a = await addProduct(db, { initialStock: 5000 });
    const b = await addProduct(db, { name: 'Cips' });
    await expect(createSale(db, { items: [{ productId: a, quantity: 1000, unitPrice: 100 }, { productId: b, quantity: 1000, unitPrice: 100 }], payments: cash(200) })).rejects.toThrow('yetersiz stok');
    expect(await stockOf(a)).toBe(5000);
    expect((await getSalesSummary(db, today)).saleCount).toBe(0);
  });
  it('eksi stok açıkken satış ve sonradan alış', async () => {
    await updateSettings(db, { allowNegativeStock: true });
    const id = await addProduct(db);
    await createSale(db, { items: [{ productId: id, quantity: 3000, unitPrice: 3000 }], payments: cash(9000) });
    expect(await stockOf(id)).toBe(-3000);
    await buy(id, 10_000, 2200);
    expect(await stockOf(id)).toBe(7000);
  });
  it('indirim dağıtımı, bölünmüş ödeme ve ödeme denetimi', async () => {
    const a = await addProduct(db, { initialStock: 9000 });
    const b = await addProduct(db, { name: 'Peynir', unit: 'kg', initialStock: 5000 });
    const items = [{ productId: a, quantity: 3000, unitPrice: 3333 }, { productId: b, quantity: 1250, unitPrice: 20_000, discount: 500 }];
    const total = 9999 + 24_500 - 1000;
    await expect(createSale(db, { items, discount: 1000, payments: cash(total - 1) })).rejects.toThrow('eşit olmalıdır');
    const id = await createSale(db, { items, discount: 1000, payments: [{ method: 'cash', amount: 3499 }, { method: 'credit_card', amount: total - 3499 }] });
    const rows = await getSaleItems(db, id);
    expect(rows.reduce((t, r) => t + r.total_price, 0)).toBe(total);
    expect(rows.reduce((t, r) => t + r.discount_amount, 0)).toBe(1500);
    const s = await getSalesSummary(db, today);
    expect(s.discountTotal).toBe(1500);
    expect(s.groups).toEqual({ cash: 3499, card: total - 3499, other: 0 });
  });
  it('adet biriminde kesirli miktar reddedilir', async () => {
    const id = await addProduct(db, { initialStock: 5000 });
    await expect(createSale(db, { items: [{ productId: id, quantity: 1500, unitPrice: 100 }], payments: cash(150) })).rejects.toThrow('tam sayı');
  });
});

describe('iptal ve iade', () => {
  it('iptal, iptal gününe ters kayıt yazar', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    const sale = await createSale(db, { items: [{ productId: id, quantity: 2000, unitPrice: 3000 }], payments: cash(6000) });
    vi.setSystemTime(new Date('2027-01-01T10:00:00+03:00'));
    await cancelSale(db, sale, 'Yanlış ürün');
    await expect(cancelSale(db, sale)).rejects.toThrow('zaten');
    expect(await stockOf(id)).toBe(10_000);
    expect((await getSalesSummary(db, today)).netSales).toBe(6000);
    expect(await getSalesSummary(db, { from: '2027-01-01', to: '2027-01-01' })).toMatchObject({ netSales: -6000, cancelTotal: 6000, cancelCount: 1, saleCount: 0, groups: { cash: -6000 } });
    expect((await getSalesSummary(db, { from: '2026-12-31', to: '2027-01-01' })).grossProfit).toBe(0);
  });
  it('parçalı iadelerin toplamı satışa kuruşu kuruşuna eşittir', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    const sale = await createSale(db, { items: [{ productId: id, quantity: 3000, unitPrice: 3334 }], discount: 2, payments: cash(10_000) });
    const [item] = await getSaleItems(db, sale);
    const give = (restockable: boolean) => createReturn(db, { saleId: sale, items: [{ saleItemId: item.id, quantity: 1000, restockable }], refundMethod: 'cash' });
    await give(true);
    await expect(cancelSale(db, sale)).rejects.toThrow('İadesi olan');
    await give(false);
    await give(true);
    await expect(give(true)).rejects.toThrow('en fazla');
    expect((await getSale(db, sale))!.status).toBe('returned');
    expect(await stockOf(id)).toBe(9000);
    const s = await getSalesSummary(db, today);
    expect(s).toMatchObject({ netSales: 0, returnTotal: 10_000, returnCount: 3, discountTotal: 0, cost: 2000, grossProfit: -2000 });
    expect(s.payments.cash).toBe(0);
  });
});

describe('alış', () => {
  it('iptal stok ve maliyeti geri alır', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    const p = await buy(id, 10_000, 3000);
    await cancelPurchase(db, p);
    expect(await getProduct(db, id)).toMatchObject({ stock_quantity: 10_000, avg_cost_x100: 200_000 });
    expect((await getSalesSummary(db, today)).purchaseTotal).toBe(0);
  });
  it('satılmış mal iptal edilemez; ödeme durumu', async () => {
    const id = await addProduct(db);
    const p = await createPurchase(db, { items: [{ productId: id, quantity: 5000, unitPrice: 1000 }], paymentMethod: 'transfer', paidAmount: 0 });
    expect(paymentState((await getPurchase(db, p))!)).toBe('unpaid');
    await payPurchase(db, p, 2000);
    expect(paymentState((await getPurchase(db, p))!)).toBe('partial');
    await expect(payPurchase(db, p, 3001)).rejects.toThrow('kalan borç');
    await createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: 3000 }], payments: cash(3000) });
    await expect(cancelPurchase(db, p)).rejects.toThrow('iptal edilemez');
  });
});

describe('ürün, kategori, sayım', () => {
  it('barkod benzersizliği alternatifleri ve UPC/EAN yazımını kapsar', async () => {
    const id = await addProduct(db, { barcodes: ['8690504000013', '036000291452'] });
    await expect(addProduct(db, { name: 'X', barcodes: ['0036000291452'] })).rejects.toMatchObject({ code: 'duplicate_barcode', data: { productId: id } });
    expect((await findByBarcode(db, '0036000291452'))!.id).toBe(id);
    expect((await findByBarcode(db, '036000291452'))!.barcode).toBe('8690504000013');
  });
  it('arama, filtre ve bütün sıralamalar', async () => {
    await addProduct(db, { name: 'İÇECEK Şişe', barcodes: ['111'], minimumStock: 5000, initialStock: 2000 });
    await addProduct(db, { name: 'Zeytin' });
    expect((await listProducts(db, { search: 'icecek sise' })).length).toBe(1);
    expect((await listProducts(db, { search: '%' })).length).toBe(0);
    expect((await listProducts(db, { stock: 'critical' })).map((p) => p.name)).toEqual(['İÇECEK Şişe']);
    expect((await listProducts(db, { stock: 'out' })).map((p) => p.name)).toEqual(['Zeytin']);
    for (const sort of Object.keys(PRODUCT_SORTS) as ProductSort[]) {
      expect((await listProducts(db, { sort, descending: true })).length).toBe(2);
    }
    expect((await listProducts(db, { sort: 'name', descending: true }))[0].name).toBe('Zeytin');
  });
  it('kategori silinince ürünler taşınır', async () => {
    const a = await saveCategory(db, { name: 'Gıda' });
    const g = await saveCategory(db, { name: 'Cips', parentId: a });
    const b = await saveCategory(db, { name: 'Diğer' });
    await expect(saveCategory(db, { name: 'GIDA' })).rejects.toThrow('zaten');
    const id = await addProduct(db, { categoryId: a, groupId: g });
    await expect(updateProduct(db, id, { name: 'a', barcodes: [], unit: 'adet', purchasePrice: 0, salePrice: 0, vatRate: 0, minimumStock: 0, categoryId: b, groupId: g })).rejects.toThrow('ait değil');
    await deleteCategory(db, a, b);
    expect(await getProduct(db, id)).toMatchObject({ category_id: b, group_id: null });
    expect((await listCategories(db)).length).toBe(1);
  });
  it('sayım farkı, bayat sayım ve silinemeyen hareketler', async () => {
    const id = await addProduct(db, { initialStock: 100_000 });
    await saveStockCount(db, { lines: [{ productId: id, systemQuantity: 100_000, countedQuantity: 95_000 }] });
    expect(await stockOf(id)).toBe(95_000);
    expect((await listMovements(db, { productId: id }))[0]).toMatchObject({ movement_type: 'count_shortage', quantity: -5000 });
    await expect(saveStockCount(db, { lines: [{ productId: id, systemQuantity: 100_000, countedQuantity: 0 }] })).rejects.toMatchObject({ code: 'stale_count' });
    await expect(db.run('DELETE FROM stock_movements')).rejects.toThrow('silinemez');
    await adjustStock(db, { productId: id, type: 'waste', quantity: 1000 });
    expect(await stockOf(id)).toBe(94_000);
  });
});

describe('raporlar', () => {
  it('ürün, kategori, seri, stok ve gün sonu birbiriyle tutar', async () => {
    const cat = await saveCategory(db, { name: 'Gıda' });
    const a = await addProduct(db, { categoryId: cat, initialStock: 10_000 });
    const b = await addProduct(db, { name: 'Su', initialStock: 10_000, purchasePrice: 500, salePrice: 1000 });
    await addProduct(db, { name: 'Satılmayan' });
    await createSale(db, { items: [{ productId: a, quantity: 2000, unitPrice: 3000 }, { productId: b, quantity: 5000, unitPrice: 1000 }], discount: 333, payments: cash(10_667) });
    const s = await getSalesSummary(db, today);
    const products = await getProductSales(db, today);
    const categories = await getCategorySales(db, today);
    for (const rows of [products, categories, await getSalesSeries(db, { from: '2026-12-01', to: '2026-12-31' }, 'week')]) {
      expect(rows.reduce((t, r) => t + r.revenue, 0)).toBe(s.netSales);
      expect(rows.reduce((t, r) => t + r.profit, 0)).toBe(s.grossProfit);
    }
    expect((await getProductSales(db, today, { order: 'worst', includeUnsold: true }))[0].name).toBe('Satılmayan');
    expect((await getSalesSeries(db, { from: '2026-01-01', to: '2026-12-31' }, 'month')).length).toBe(12);
    expect((await getStockSeries(db, today, 'day'))[0]).toMatchObject({ incoming: 25_000, outgoing: 6500 });
    expect(await getStockReport(db)).toMatchObject({ productCount: 3, outCount: 1, costValue: 18_500 });
    expect((await getDashboard(db)).today.netSales).toBe(10_667);

    const before = await buildDayEnd(db, today.from);
    await closeDay(db, today.from);
    await closeDay(db, today.from, 'düzeltme');
    const closings = await listClosings(db);
    expect(closings.map((c) => c.revision)).toEqual([2, 1]);
    expect(closings[1].data).toEqual(before);
    expect(before.timeZone).toContain('UTC+03:00');
    expect(await stockOf(a)).toBe(8000);
    await expect(closeDay(db, '2027-01-05')).rejects.toThrow('Gelecek');
  });
});

it('eşzamanlı çağrılar sıraya girer', async () => {
  const id = await addProduct(db, { initialStock: 5000 });
  const results = await Promise.allSettled(Array.from({ length: 8 }, () =>
    createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: 100 }], payments: cash(100) })));
  expect(results.filter((r) => r.status === 'fulfilled').length).toBe(5);
  expect(await stockOf(id)).toBe(0);
});
