import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { addToCart, EMPTY_CART, patchLine, readBatchLine, setCartVat } from '@/features/batches/purchaseLines';
import { addToTransfer, readTransferLine } from '@/features/branches/transferModel';
import { costBasis, emptyForm, readForm } from '@/features/products/formModel';
import { loadReport } from '@/features/reports/load';
import { getBranchComparison } from '@/features/reports/queries';
import { addScanned, toCountLines } from '@/features/stock/countModel';
import { qtyError, readCart, readPurchaseLine, readQty, stepQty } from '@/features/transactions/cart';
import { toDay } from '@/lib/dates';
import { addOne, parseQty, qtyReading } from '@/lib/numbers';
import { getSlowStock } from '@/services/analysis';
import { listBranches, saveBranch, transferStock } from '@/services/branches';
import { getProduct, getProductStats, listPriceHistory, setProductActive, updateProduct } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchase } from '@/services/purchases';
import { getDashboard, getStockByUnit, getStockReport } from '@/services/reports';
import { cancelSale, createSale, getSaleItems } from '@/services/sales';
import { DEFAULT_SETTINGS, updateSettings } from '@/services/settings';
import { adjustStock, listMovements, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => { db = await testDb(); });
const product = async (id: number) => (await getProduct(db, id))!;
const buy = (...items: [id: number, quantity: number, unitPrice: number][]) =>
  createPurchase(db, { items: items.map(([productId, quantity, unitPrice]) => ({ productId, quantity, unitPrice })), paymentMethod: 'cash' });
const sell = async (id: number, quantity: number) => {
  const saleId = await createSale(db, { items: [{ productId: id, quantity, unitPrice: 3000 }], payments: [{ method: 'cash', amount: quantity * 3 }] });
  return { ...(await getSaleItems(db, saleId))[0], saleId };
};

describe('miktar birime göre okunur', () => {
  it.each([
    ['1.000', 'adet', 1_000_000], ['1.000.000', 'adet', 1_000_000_000], ['12.500', 'g', 12_500_000], ['1.250', 'ml', 1_250_000],
    ['1.5', 'adet', 1500], ['1,5', 'adet', 1500], ['1.50', 'adet', 1500], ['0.250', 'adet', 250], ['1,000', 'adet', null], ['1000', 'adet', 1_000_000],
    ['1.250', 'kg', 1250], ['1,250', 'kg', 1250], ['1.5', 'kg', 1500], ['1.234,5', 'kg', 1_234_500], ['1.000.000', 'kg', 1_000_000_000],
  ])('%s %s = %s', (text, unit, expected) => expect(parseQty(text, unit)).toBe(expected));
  it('tam sayılı birimde 1.5 hatadır, 15 olmaz', () => {
    expect(readQty('1.5', 'adet')).toBeNull();
    expect(qtyError('1.5', 'adet')).toContain('tam sayı');
  });
  it('belirsiz yazım nasıl okunduğunu söyler', () => {
    expect(qtyReading('1.250', 'kg')).toBe('1,25 kg olarak kaydedilir');
    expect(qtyReading('1.000', 'litre')).toBe('1 litre olarak kaydedilir');
    for (const [text, unit] of [['1.250', 'adet'], ['1,250', 'kg'], ['1.25', 'kg'], ['0.250', 'kg'], ['1.250,5', 'kg'], ['', 'kg']]) expect(qtyReading(text, unit)).toBeNull();
  });
  it('okunamayan miktar yeniden okutulunca 1 olmaz', async () => {
    const p = await product(await addProduct(db));
    const [line] = addScanned([], p);
    expect(addScanned([{ ...line, counted: '1,000' }], p)[0].counted).toBe('1,000');
    expect(addToCart(patchLine(addToCart(EMPTY_CART, p), 1, { qty: '1,000' }), p).lines[0].qty).toBe('1,000');
    expect(addToTransfer([{ productId: p.id, name: '', unit: 'adet', qty: '1,000' }], p, 2_000_000)).toMatchObject({ lines: [{ qty: '1,000' }], refused: expect.stringContaining('düzeltin') });
    expect([addOne('', 'adet'), addOne('2', 'adet'), addOne('x', 'kg')]).toEqual(['1', '3', 'x']);
  });
  it('bütün formlar aynı okumayı kullanır', async () => {
    expect(readCart([{ productId: 1, name: '', unit: 'adet', qty: '1.000', price: '2', discount: '', discountKind: 'amount' }], '', 'amount').totals.total).toBe(200_000);
    expect([stepQty('1.000', 'adet', 1), stepQty('1.000', 'adet', -1), stepQty('1.000', 'kg', 1)]).toEqual(['1001', '999', '1,1']);
    expect(readPurchaseLine({ productId: 1, name: '', unit: 'adet', qty: '1.000', unitPrice: '2', total: '', basis: 'unit' })).toMatchObject({ quantity: 1_000_000, total: 200_000 });
    expect(readTransferLine({ productId: 1, name: '', unit: 'adet', qty: '1.000' }, 2_000_000)).toEqual({ quantity: 1_000_000, error: null });
    expect(addToTransfer([{ productId: 1, name: '', unit: 'adet', qty: '1.000' }], { id: 1, name: '', unit: 'adet' }, 2_000_000).lines[0].qty).toBe('1001');
    const form = { ...emptyForm(DEFAULT_SETTINGS), name: 'Su', sale: '5', initial: '1.000', minimum: '1.000', maximum: '2.000' };
    expect(readForm(form).input).toMatchObject({ initialStock: 1_000_000, minimumStock: 1_000_000, maximumStock: 2_000_000 });
    expect(readForm({ ...form, unit: 'kg' }).input).toMatchObject({ initialStock: 1000, minimumStock: 1000, maximumStock: 2000 });
    const p = await product(await addProduct(db));
    const [line] = addScanned([], p);
    expect(toCountLines([{ ...line, counted: '1.000' }])[0].countedQuantity).toBe(1_000_000);
    expect(addScanned([{ ...line, counted: '1.000' }], p)[0].counted).toBe('1001');
    const cart = patchLine(addToCart(EMPTY_CART, p), 1, { qty: '1.000' });
    expect(addToCart(cart, p).lines[0].qty).toBe('1001');
  });
});

describe('bedelsiz mal', () => {
  it('alış fiyatını değiştirmez, maliyeti dağıtır, iptalde her şey geri döner', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    const before = await listPriceHistory(db, id);
    const free = await buy([id, 10_000, 0]);
    expect(await product(id)).toMatchObject({ purchase_price: 2000, avg_cost_x100: 100_000, stock_quantity: 20_000 });
    expect(await listPriceHistory(db, id)).toEqual(before);
    await cancelPurchase(db, free);
    expect(await product(id)).toMatchObject({ purchase_price: 2000, avg_cost_x100: 200_000, stock_quantity: 10_000 });
    expect(await listPriceHistory(db, id)).toEqual(before);
  });
  it('fiyat son ücretli satırdan gelir; sıra önemsizdir', async () => {
    for (const freeFirst of [true, false]) {
      const id = await addProduct(db, { name: `Ürün ${freeFirst}` });
      const lines: [number, number, number][] = [[id, 10_000, 2400], [id, 2000, 0]];
      const purchase = await buy(...(freeFirst ? lines.reverse() : lines));
      expect(await product(id)).toMatchObject({ purchase_price: 2400, avg_cost_x100: 200_000 });
      expect((await listPriceHistory(db, id)).filter((h) => h.kind === 'purchase').map((h) => h.new_price)).toEqual([2400, 2000]);
      expect((await getProductStats(db, id)).last_purchase_price).toBe(2400);
      await cancelPurchase(db, purchase);
      expect(await product(id)).toMatchObject({ purchase_price: 2000, avg_cost_x100: 200_000, stock_quantity: 0 });
    }
  });
  it('sonraki bedelsiz alış, geçmiş tarihli ücretli alışın fiyatını engellemez ve iptalde fiyat sayılmaz', async () => {
    const id = await addProduct(db);
    const paid = await buy([id, 5000, 2200]);
    await buy([id, 1000, 0]);
    const last = await buy([id, 5000, 2600]);
    await buy([id, 1000, 0]);
    await cancelPurchase(db, last);
    expect((await product(id)).purchase_price).toBe(2200);
    await cancelPurchase(db, paid);
    expect((await product(id)).purchase_price).toBe(2000);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
  it('ücretli alış iptal edilince kalan bedelsiz malın maliyeti sıfıra döner', async () => {
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    await cancelPurchase(db, await buy([id, 10_000, 1000]));
    expect((await product(id)).avg_cost_x100).toBe(0);
  });
  it('elle giriş yapılmamış ücretsiz stokta ürün düzenlemek maliyeti değiştirmez', async () => {
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    const input = { name: 'Yeni ad', barcodes: [], unit: 'adet' as const, purchasePrice: 2500, salePrice: 3000, vatRate: 2000, minimumStock: 0 };
    await updateProduct(db, id, input);
    expect((await product(id)).avg_cost_x100).toBe(0);
    // Fiyatı hiç girilmemiş stok ise ilk fiyatla değerlenir
    const unpriced = await addProduct(db, { name: 'Fiyatsız', purchasePrice: 0, initialStock: 5000 });
    await updateProduct(db, unpriced, { ...input, name: 'Fiyatsız' });
    expect((await product(unpriced)).avg_cost_x100).toBe(250_000);
  });
  it.each(['average', 'fifo'] as const)('bedelsiz stok 0 maliyetle satılır (%s)', async (costMethod) => {
    await updateSettings(db, { costMethod });
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    expect(await sell(id, 2000)).toMatchObject({ cost_total: 0, unit_cost_snapshot_x100: 0 });
    await adjustStock(db, { productId: id, type: 'manual_in', quantity: 1000 });
    expect((await product(id)).avg_cost_x100).toBe(0);
    await adjustStock(db, { productId: id, type: 'waste', quantity: 1000 });
    expect((await listMovements(db, { types: ['waste'] }))[0].cost_total).toBe(0);
    expect(costBasis(await product(id), 2000, costMethod, costMethod === 'fifo' ? 0 : null).unitCost).toBe(0);
  });
  it.each(['average', 'fifo'] as const)('eksiye düşen pay ve stoksuz satış alış fiyatıyla tahmin edilir (%s)', async (costMethod) => {
    await updateSettings(db, { costMethod, allowNegativeStock: true });
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    expect((await sell(id, 8000)).cost_total).toBe(3 * 2000);
    expect((await sell(id, 1000)).cost_total).toBe(2000);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
  it('FIFO: satışın şubesinde parti yoksa diğer şubedeki bedelsiz stokun maliyeti geçerlidir', async () => {
    await updateSettings(db, { costMethod: 'fifo', allowNegativeStock: true });
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 5000 }] });
    expect((await sell(id, 2000)).cost_total).toBe(0);
  });
  it('bedelsiz malın satışı iptal edilince maliyet 0 kalır', async () => {
    const id = await addProduct(db);
    await buy([id, 5000, 0]);
    await cancelSale(db, (await sell(id, 5000)).saleId);
    expect(await product(id)).toMatchObject({ avg_cost_x100: 0, stock_quantity: 5000 });
  });
});

describe('satıştan sonra iptal edilen alış', () => {
  it('bedelsiz alış iptal edilince değer kalan birkaç adede yığılmaz', async () => {
    const id = await addProduct(db);
    await buy([id, 10_000, 1000]);
    const free = await buy([id, 10_000, 0]);
    await sell(id, 9000);
    await cancelPurchase(db, free);
    expect(await product(id)).toMatchObject({ stock_quantity: 1000, avg_cost_x100: 100_000 });
  });
  it('pahalı alış iptal edilince kalan mal kendi maliyetinin altına düşmez; satış yoksa ortalama aynen geri döner', async () => {
    const id = await addProduct(db);
    await buy([id, 10_000, 1000]);
    await cancelPurchase(db, await buy([id, 10_000, 2000]));
    expect((await product(id)).avg_cost_x100).toBe(100_000);
    const dear = await buy([id, 10_000, 2000]);
    await sell(id, 5000);
    await cancelPurchase(db, dear);
    expect(await product(id)).toMatchObject({ stock_quantity: 5000, avg_cost_x100: 100_000 });
  });
});

describe('KDV hariç fiyat girişi', () => {
  const milk = { id: 1, name: 'Süt', unit: 'adet' as const, purchase_price: 1200, track_expiry: 0, vat_rate: 2000 };
  it('birim ve toplam girişini KDV dahile çevirir', () => {
    const cart = addToCart(EMPTY_CART, milk, 'excluded');
    // Kayıtlı alış fiyatı KDV dahildir; alana KDV hariç karşılığı yazılır
    expect(cart.lines[0]).toMatchObject({ unitPrice: '10,00', total: '10,00' });
    expect(readBatchLine(cart.lines[0], 'excluded')).toMatchObject({ unitPrice: 1200, total: 1200, netTotal: 1000 });
    const unit = patchLine(cart, 1, { qty: '3', unitPrice: '33,33', basis: 'unit' }).lines[0];
    expect(readBatchLine(unit, 'excluded')).toMatchObject({ unitPrice: 4000, total: 11_999, netTotal: 9999 });
    const total = patchLine(cart, 1, { qty: '3', total: '100', basis: 'total' }).lines[0];
    expect(total.unitPrice).toBe('33,33');
    expect(readBatchLine(total, 'excluded')).toMatchObject({ unitPrice: 4000, total: 12_000, netTotal: 10_000 });
    expect(readBatchLine(total, 'included')).toMatchObject({ unitPrice: 3333, total: 10_000 });
  });
  it('tür değişince elle yazılan tutar kalır, kayıtlı fiyattan gelen yeniden hesaplanır', () => {
    let cart = addToCart(addToCart(EMPTY_CART, milk), { ...milk, id: 2 });
    cart = patchLine(cart, 2, { unitPrice: '50', basis: 'unit' });
    cart = setCartVat(cart, 'excluded');
    expect(cart.lines.map((l) => [l.unitPrice, l.total])).toEqual([['10,00', '10,00'], ['50', '50,00']]);
    expect(setCartVat(cart, 'included').lines.map((l) => l.unitPrice)).toEqual(['12,00', '50']);
  });
  it('her miktar, oran ve fiyatta servis kaydı kabul eder; satırlar toplamı verir', async () => {
    const ids = { adet: await addProduct(db, { name: 'A' }), kg: await addProduct(db, { name: 'K', unit: 'kg' }) };
    for (const [unit, quantities] of [['adet', ['1', '7', '144']], ['kg', ['0,05', '0,125', '1,333', '27,75']]] as const) {
      for (const vatRate of [0, 100, 1000, 2000]) {
        for (const amount of ['0,01', '0,07', '3,33', '12,99', '199,95']) {
          const lines = quantities.flatMap((qty) => (['unit', 'total'] as const).map((basis, key) => readBatchLine({
            productId: ids[unit], name: '', unit, qty, unitPrice: amount, total: amount, basis, key, expiry: '', batch: '', dated: false, vatRate, listPrice: null,
          }, 'excluded')));
          const total = lines.reduce((t, l) => t + l.total, 0);
          const id = await createPurchase(db, {
            items: lines.map((l) => ({ productId: ids[unit], quantity: l.quantity!, unitPrice: l.unitPrice!, totalPrice: l.total })), paymentMethod: 'cash', paidAmount: Math.max(0, total - 1),
          });
          expect(await getPurchase(db, id)).toMatchObject({ total_amount: total, paid_amount: Math.max(0, total - 1) });
          for (const l of lines) expect(Math.abs(l.total - l.netTotal * (1 + vatRate / 10_000))).toBeLessThanOrEqual(0.5001);
        }
      }
    }
  });
});

describe('pasif ürünün stoku', () => {
  it('değere dahildir, sayılara değil; bütün ekranlar aynı toplamı verir', async () => {
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    await addProduct(db, { name: 'Aktif', initialStock: 2000 });
    const passive = await addProduct(db, { name: 'Pasif', initialStock: 5000, minimumStock: 9000 });
    const empty = await addProduct(db, { name: 'Boş pasif' });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: passive, quantity: 3000 }] });
    await setProductActive(db, passive, false);
    await setProductActive(db, empty, false);
    const report = await getStockReport(db);
    expect(report).toEqual({ productCount: 1, outCount: 0, criticalCount: 0, costValue: 14_000, saleValue: 21_000, passiveCount: 1 });
    expect(await getStockReport(db, depot)).toMatchObject({ productCount: 1, outCount: 1, costValue: 6000, passiveCount: 1 });
    expect(await getDashboard(db)).toMatchObject({ productCount: 1, outCount: 0, criticalCount: 0, stockQuantity: 7000, passiveCount: 1 });
    expect(await getStockByUnit(db)).toEqual([{ unit: 'adet', quantity: 7000 }]);
    const branches = await listBranches(db);
    expect(branches.map((b) => [b.product_count, b.passive_count, b.cost_value])).toEqual([[1, 1, 8000], [0, 1, 6000]]);
    const range = { from: toDay(), to: toDay() };
    expect((await getBranchComparison(db, range)).reduce((t, b) => t + b.costValue, 0)).toBe(report.costValue);
    expect((await getSlowStock(db, { days: 30 })).stockCost).toBe(report.costValue);

    for (const branchId of [undefined, 1, depot]) {
      const { doc } = await loadReport(db, 'stock', { ...range, branchId }, 'revenue');
      const table = doc.tables.find((t) => t.title === 'Ürün stokları')!;
      const index = table.columns.findIndex((c) => c.label === 'Maliyet değeri');
      expect(table.rows.reduce((t, r) => t + Number(r[index]), 0)).toBe(table.total![index]);
      expect(table.view.at(-1)).toMatchObject({ title: 'Pasif', subtitle: expect.stringContaining('Pasif') });
      expect(JSON.stringify(doc.notes)).toContain('1 pasif ürün');
    }
  });
});
