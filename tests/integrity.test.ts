import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { parseAmount, parseCsv, detectLayout, parseRows } from '@/features/pos/parse';
import { getDayDetail, importTransactions, saveManualReport } from '@/features/pos/service';
import { dayEndReport, posLines } from '@/features/reports/dayEnd';
import { getPosDays } from '@/features/reports/queries';
import { readPurchaseLine } from '@/features/transactions/cart';
import { getFifoCost } from '@/features/products/formModel';
import { parseMoney, parseQty } from '@/lib/numbers';
import { buildDayEnd } from '@/services/dayEnd';
import { PAYMENT_METHODS } from '@/services/domain';
import { getProduct, updateProduct, type ProductInput } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchase } from '@/services/purchases';
import { getCategorySales, getProductSales, getSalesSummary, getStockReport } from '@/services/reports';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, listMovements, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

const DAY = '2026-12-31';
const today = { from: DAY, to: DAY };
let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${DAY}T12:00:00+03:00`) });
  db = await testDb();
});
afterEach(async () => {
  expect(await verifyStockIntegrity(db)).toEqual([]);
  vi.useRealTimers();
});

const tick = () => vi.setSystemTime(Date.now() + 1000);
const buy = (productId: number, quantity: number, unitPrice: number, day?: string) => {
  tick();
  return createPurchase(db, { items: [{ productId, quantity, unitPrice }], paymentMethod: 'cash', day });
};
const sell = (productId: number, quantity: number, unitPrice = 5000) => {
  tick();
  return createSale(db, { items: [{ productId, quantity, unitPrice }], payments: [{ method: 'cash', amount: (quantity * unitPrice) / 1000 }] });
};
const costOf = async (saleId: number) => (await getSaleItems(db, saleId))[0].cost_total;
const input: ProductInput = { name: 'Çikolata', barcodes: [], unit: 'adet', purchasePrice: 2000, salePrice: 3000, vatRate: 2000, minimumStock: 0 };

describe('alış fiyatı', () => {
  const price = async (id: number) => (await getProduct(db, id))!.purchase_price;
  it('tek alış iptal edilince elle girilen fiyata ve maliyete döner', async () => {
    const id = await addProduct(db);
    await cancelPurchase(db, await buy(id, 1000, 200_000));
    expect(await price(id)).toBe(2000);
    expect((await getProduct(db, id))!.avg_cost_x100).toBe(200_000);
  });
  it('alıştan sonra elle değiştirilen fiyat, eski alışın iptaliyle bozulmaz', async () => {
    const id = await addProduct(db);
    const first = await buy(id, 1000, 2100);
    await buy(id, 1000, 2200);
    tick();
    await updateProduct(db, id, { ...input, purchasePrice: 2500 });
    await cancelPurchase(db, first);
    expect(await price(id)).toBe(2500);
  });
  it('geç girilen eski tarihli fatura son alış fiyatını ezmez', async () => {
    const id = await addProduct(db);
    await buy(id, 1000, 3000);
    const late = await buy(id, 1000, 1500, '2026-12-01');
    expect(await price(id)).toBe(3000);
    await cancelPurchase(db, late);
    expect(await price(id)).toBe(3000);
  });
  it('ilk maliyeti girilmemiş stok, alış fiyatı yazılınca değerlenir', async () => {
    const id = await addProduct(db, { purchasePrice: 0, initialStock: 10_000 });
    await updateProduct(db, id, input);
    expect((await getStockReport(db)).costValue).toBe(20_000);
    await buy(id, 10_000, 3000);
    expect((await getProduct(db, id))!.avg_cost_x100).toBe(250_000);
    await updateSettings(db, { costMethod: 'fifo' });
    expect(await costOf(await sell(id, 1000))).toBe(2000);
  });
});

describe('alış satır toplamı', () => {
  it('toplamdan girilen tutar kuruşu kuruşuna kaydedilir ve iptalde geri alınır', async () => {
    const line = readPurchaseLine({ productId: 1, name: '', unit: 'adet', qty: '1000', unitPrice: '', total: '333,33', basis: 'total' });
    expect(line.total).toBe(33_333);
    const id = await addProduct(db, { initialStock: 1_000_000, purchasePrice: 50 });
    const p = await createPurchase(db, { items: [{ productId: id, quantity: line.quantity!, unitPrice: line.unitPrice!, totalPrice: line.total }], paymentMethod: 'cash' });
    expect(await getPurchase(db, p)).toMatchObject({ total_amount: 33_333, paid_amount: 33_333 });
    expect((await listMovements(db, { productId: id }))[0].unit_cost_x100).toBe(3333);
    await cancelPurchase(db, p);
    expect(Math.abs((await getProduct(db, id))!.avg_cost_x100 - 5000)).toBeLessThanOrEqual(1);
    await expect(createPurchase(db, { items: [{ productId: id, quantity: 1000, unitPrice: 100, totalPrice: 500 }], paymentMethod: 'cash' })).rejects.toThrow('toplam');
  });
});

describe('FIFO', () => {
  beforeEach(() => updateSettings(db, { costMethod: 'fifo' }));
  it('iptal edilen satışın malı sıranın başına döner', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await buy(id, 10_000, 3000);
    await cancelSale(db, await sell(id, 5000));
    expect(await costOf(await sell(id, 10_000))).toBe(20_000);
  });
  it('gösterilen sıradaki maliyet satışa yazılanla aynıdır', async () => {
    const id = await addProduct(db, { initialStock: 1000 });
    await buy(id, 10_000, 3000);
    await cancelSale(db, await sell(id, 1000));
    expect(await getFifoCost(db, id)).toBe(200_000);
    expect(await costOf(await sell(id, 1000))).toBe(2000);
  });
  it('stok değeri + satılan malın maliyeti = alış tutarı', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await buy(id, 10_000, 3000);
    await sell(id, 10_000);
    expect((await getStockReport(db)).costValue).toBe(30_000);
  });
});

describe('maliyet yöntemi değişince', () => {
  it('toplam maliyet alış tutarını aşmaz; ayrışma yoksa parti maliyetleri korunur', async () => {
    const [a, b] = [await addProduct(db, { initialStock: 10_000 }), await addProduct(db, { name: 'Cips', initialStock: 10_000 })];
    await buy(a, 10_000, 3000);
    await buy(b, 10_000, 3000);
    const first = await costOf(await sell(a, 10_000));
    await updateSettings(db, { costMethod: 'fifo' });
    expect(first + (await costOf(await sell(a, 10_000)))).toBe(50_000);
    expect(await costOf(await sell(b, 10_000))).toBe(20_000);
  });
});

describe('sayı okuma', () => {
  it('sıfırla başlayan grup binlik değildir', () => {
    expect(parseMoney('0.500')).toBe(50);
    expect(parseMoney('0.505')).toBeNull();
    expect(parseAmount('0,125')).toBeNull();
    expect(parseAmount('0,500')).toBe(50);
    expect(parseMoney('1.500')).toBe(150_000);
  });
  it('bozuk binlik ayracı sessizce başka tutara dönüşmez', () => {
    for (const text of ['1.25,50', '12.5,0', '1,2.345,6', '12,34.50']) expect([text, parseMoney(text)]).toEqual([text, null]);
    expect(parseMoney('1.234.567,89')).toBe(123_456_789);
    expect(parseMoney('1,234,567.89')).toBe(123_456_789);
    expect(parseMoney('1234.567,89')).toBe(123_456_789);
    expect(parseQty('1.250,5', 'kg')).toBe(1_250_500);
  });
});

describe('POS', () => {
  const pay = async (method: 'cash' | 'credit_card', amount: number) => {
    const id = await addProduct(db, { initialStock: 1000 });
    await createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: amount }], payments: [{ method, amount }] });
  };
  const differences = async () => [(await buildDayEnd(db, DAY)).posDifference, (await getDayDetail(db, DAY, 1))!.difference, (await getPosDays(db, today))[0].difference];
  it('kasa ve kart raporu birlikteyken kart bir kez sayılır', async () => {
    await pay('cash', 4000);
    await pay('credit_card', 6000);
    await saveManualReport(db, { day: DAY, type: 'pos', total: 6000 });
    expect(await differences()).toEqual([0, 0, 0]);
    await saveManualReport(db, { day: DAY, type: 'register', total: 10_000, cash: 4000, card: 6000 });
    expect(await differences()).toEqual([0, 0, 0]);
  });
  it('yalnız nakit içeren kasa raporu kart raporuyla tamamlanır; dağılımsız kasa toplamı kartı kapsar', async () => {
    await pay('cash', 4000);
    await pay('credit_card', 6000);
    await saveManualReport(db, { day: DAY, type: 'pos', total: 6000 });
    const { id } = (await getDayDetail(db, DAY, 1))!.reports[0];
    await saveManualReport(db, { day: DAY, type: 'register', total: 4000, cash: 4000, card: 0 });
    expect(await differences()).toEqual([0, 0, 0]);
    expect((await getDayDetail(db, DAY, 1))!.reports[0].id).toBe(id);
  });
  it('dağılımı bilinmeyen kasa toplamında yöntem farkı uydurulmaz', async () => {
    await pay('cash', 4000);
    await saveManualReport(db, { day: DAY, type: 'pos', total: 1000 });
    await saveManualReport(db, { day: DAY, type: 'register', total: 4000 });
    const data = await buildDayEnd(db, DAY);
    expect(data.pos).toMatchObject({ total: 4000, card: 1000 });
    expect(posLines(data).map((l) => [l.key, l.difference])).toEqual([['total', 0]]);
    expect(dayEndReport(data, { businessName: '', createdAt: 0 }).doc.tables.find((t) => t.title === 'POS karşılaştırması')!.rows).toHaveLength(1);
  });
  it('tek satırlık saatsiz dosya, büyüyen dosyayla yeniden gelince mükerrer olmaz', async () => {
    const read = (text: string) => { const t = parseCsv(text); return parseRows(t, detectLayout(t), { type: 'pos', today: DAY }).rows; };
    const head = 'Tarih;Tutar\n30.12.2026 00:00;10\n';
    await importTransactions(db, { rows: read(head), type: 'pos', source: 'csv' });
    expect(await importTransactions(db, { rows: read(`${head}30.12.2026 00:00;20\n`), type: 'pos', source: 'csv' })).toMatchObject({ added: 1, duplicates: 1 });
  });
  it('noktalı tarihte hatalı tek satır diğerlerini ay-gün sırasına çevirmez', () => {
    const t = parseCsv('Tarih;Tutar\n05.12.2026;10\n05.13.2026;20');
    const { rows, skipped } = parseRows(t, detectLayout(t), { type: 'pos', today: DAY });
    expect([rows.map((r) => r.day), skipped.map((r) => r.reason)]).toEqual([['2026-12-05'], ['Tarih okunamadı']]);
  });
  it('"İptal: Evet" sütunu satış sayılmaz', () => {
    const t = parseCsv('Tarih;Tutar;İptal\n30.12.2026;10;Hayır\n30.12.2026;20;Evet\n30.12.2026;30;');
    expect(parseRows(t, detectLayout(t), { type: 'pos', today: DAY }).rows.map((r) => r.amount)).toEqual([1000, 3000]);
    const r = parseCsv('Tarih;Tutar;İade mi?\n30.12.2026;10;Hayır\n30.12.2026;20;Evet');
    expect(parseRows(r, detectLayout(r), { type: 'pos', today: DAY }).rows.map((x) => x.amount)).toEqual([1000, -2000]);
  });
});

/** Tohumlu rastgele işlem dizisi: hangi sırayla yapılırsa yapılsın toplamlar birbirini tutmalı. */
describe.each([1, 2, 3, 4, 5, 6, 7, 8])('rastgele işlemler %i', (seed) => {
  it.each(['average', 'fifo'] as const)('%s', async (costMethod) => {
    let state = seed * 7919;
    const rnd = (n: number) => { state = (state * 48271) % 2147483647; return state % n; };
    await updateSettings(db, { costMethod, profitVat: seed % 2 ? 'included' : 'excluded' });
    const ids = [await addProduct(db, { initialStock: 20_000 }), await addProduct(db, { name: 'Peynir', unit: 'kg', vatRate: 100, initialStock: 9_500 })];
    let value = 20 * 2000 + 9.5 * 2000;
    const sales: number[] = [];
    const purchases: { id: number; total: number }[] = [];
    let steps = 0;
    for (let i = 0; i < 120; i++) {
      tick();
      const k = rnd(ids.length);
      const qty = k ? 1 + rnd(5000) : (1 + rnd(5)) * 1000;
      try {
        switch (rnd(6)) {
          case 0: { const unit = 1500 + rnd(1500); const id = await buy(ids[k], qty, unit); const total = (await getPurchase(db, id))!.total_amount; purchases.push({ id, total }); value += total; break; }
          case 1: case 2: {
            const items = [{ productId: ids[k], quantity: qty, unitPrice: 2000 + rnd(3000) }, { productId: ids[k], quantity: k ? 777 : 1000, unitPrice: 3333 }];
            const gross = items.reduce((t, x) => t + Math.round((x.quantity * x.unitPrice) / 1000), 0);
            const discount = rnd(Math.min(gross, 900));
            const card = rnd(gross - discount);
            sales.push(await createSale(db, { items, discount, payments: [{ method: PAYMENT_METHODS[rnd(5)], amount: card }, { method: 'cash' as const, amount: gross - discount - card }].filter((p) => p.amount > 0) }));
            break;
          }
          case 3: if (sales.length) await cancelSale(db, sales[rnd(sales.length)]); break;
          case 4: if (sales.length) {
            const saleId = sales[rnd(sales.length)];
            const item = (await getSaleItems(db, saleId))[rnd(2)];
            const left = item.quantity - item.returned_quantity;
            await createReturn(db, { saleId, items: [{ saleItemId: item.id, quantity: k ? left : 1000, restockable: rnd(3) > 0 }], refundMethod: PAYMENT_METHODS[rnd(5)] });
          } break;
          case 5: if (seed <= 4 && purchases.length) { const p = purchases[rnd(purchases.length)]; await cancelPurchase(db, p.id); value -= p.total; } else await adjustStock(db, { productId: ids[k], type: 'manual_in', quantity: 0 }); break;
        }
        steps++;
      } catch (error) {
        expect((error as Error).name + (error as Error).message).toMatch(/AppError/);
      }
      expect(await verifyStockIntegrity(db)).toEqual([]);
    }
    expect(steps).toBeGreaterThan(40);
    const s = await getSalesSummary(db, today);
    expect(Object.values(s.payments).reduce((a, b) => a + b, 0)).toBe(s.netSales);
    for (const rows of [await getProductSales(db, today), await getCategorySales(db, today)]) {
      expect(rows.reduce((t, r) => t + r.revenue, 0)).toBe(s.netSales);
      expect(rows.reduce((t, r) => t + r.profit, 0)).toBe(s.grossProfit);
    }
    const drift = value - s.cost - (await getStockReport(db)).costValue;
    // Alış iptali malı kendi fiyatıyla çıkarır; onun dışında alınan değer ya stokta ya satılan malın maliyetindedir.
    if (seed > 4) expect(Math.abs(drift)).toBeLessThan(s.cost / 1000);
  });
});
