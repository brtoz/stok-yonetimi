import { beforeEach, describe, expect, it, vi } from 'vitest';

import { emptyForm, formFromProduct, getFifoCost, readForm } from '@/features/products/formModel';
import { addToCart, EMPTY_CART, patchLine, readBatchLine, readExpiry, removeLine, splitLine } from '@/features/batches/purchaseLines';
import type { Db } from '@/db/types';
import { addDays, toDay } from '@/lib/dates';
import { listBatches } from '@/services/batches';
import { saveBranch, setActiveBranch, transferStock } from '@/services/branches';
import { createProduct, getProduct } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchase, getPurchaseItems } from '@/services/purchases';
import { createSale } from '@/services/sales';
import { DEFAULT_SETTINGS, updateSettings } from '@/services/settings';
import { verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }));
vi.mock('@/ui/feedback', () => ({ confirm }));
const { confirmMissingExpiry, daysLabel, expiryBadge } = await import('@/features/batches/labels');

let db: Db;
beforeEach(async () => { db = await testDb(); });
const day = (n: number) => addDays(toDay(), n);
const milk = { id: 1, name: 'Süt', unit: 'adet' as const, purchase_price: 1000, track_expiry: 1, vat_rate: 100 };
const left = async (id: number) => (await listBatches(db, id)).map((b) => [b.expiry_date, b.batch_number, b.remaining]);

describe('alış satırları', () => {
  it('aynı barkod son satırı artırır; farklı SKT ayrı satır olur', () => {
    let cart = addToCart(addToCart(EMPTY_CART, milk), milk);
    expect(cart.lines).toMatchObject([{ key: 1, qty: '2', total: '20,00', dated: true }]);
    cart = splitLine(cart, 1);
    cart = addToCart(cart, { ...milk, id: 2, track_expiry: 0 });
    expect(cart.lines.map((l) => [l.key, l.productId, l.qty, l.dated])).toEqual([[1, 1, '2', true], [2, 1, '1', true], [3, 2, '1', false]]);
    // Araya başka ürün girince de sütün en son açılan satırı artar
    cart = addToCart(cart, milk);
    expect(cart.lines.map((l) => l.qty)).toEqual(['2', '2', '1']);
    expect(cart.lines[1]).toMatchObject({ unitPrice: '10,00', total: '20,00' });
    cart = patchLine(cart, 2, { expiry: '31.12.29', qty: '5' });
    expect(cart.lines.map((l) => [l.expiry, l.total])).toEqual([['', '20,00'], ['31.12.29', '50,00'], ['', '10,00']]);
    cart = removeLine(cart, 2);
    expect(addToCart(cart, milk).lines.map((l) => [l.key, l.qty])).toEqual([[1, '3'], [3, '1']]);
  });
  it('okunamayan tarih hatadır, boş tarih değildir', () => {
    expect(readExpiry('')).toEqual({ day: null, error: null });
    expect(readExpiry('12.27')).toEqual({ day: '2027-12-31', error: null });
    expect(readExpiry('31.02.27').error).toBeTruthy();
    const [line] = addToCart(EMPTY_CART, milk).lines;
    expect(readBatchLine({ ...line, expiry: '1.2.2030' })).toMatchObject({ quantity: 1000, unitPrice: 1000, expiryDate: '2030-02-01', expiryError: null, error: null });
  });
});

describe('aynı ürün iki SKT ile alınır', () => {
  const buy = (id: number) => createPurchase(db, {
    items: [
      { productId: id, quantity: 3000, unitPrice: 1000, expiryDate: day(40), batchNumber: 'B' },
      { productId: id, quantity: 2000, unitPrice: 1500, expiryDate: day(10), batchNumber: ' A ' },
    ], paymentMethod: 'cash',
  });
  it('her satır kendi partisini açar, iptalde ikisi de geri alınır', async () => {
    for (const costMethod of ['average', 'fifo'] as const) {
      await updateSettings(db, { costMethod });
      const id = await addProduct(db, { name: costMethod, initialStock: 1000, purchasePrice: 800, initialExpiry: day(1) });
      const purchase = await buy(id);
      expect(await left(id)).toEqual([[day(1), null, 1000], [day(10), 'A', 2000], [day(40), 'B', 3000]]);
      expect((await getPurchaseItems(db, purchase)).map((i) => [i.quantity, i.expiry_date, i.batch_number])).toEqual([[3000, day(40), 'B'], [2000, day(10), 'A']]);
      expect(await getPurchase(db, purchase)).toMatchObject({ total_amount: 6000, item_names: costMethod });
      await cancelPurchase(db, purchase);
      expect(await left(id)).toEqual([[day(1), null, 1000]]);
      const product = (await getProduct(db, id))!;
      expect(product).toMatchObject({ stock_quantity: 1000, purchase_price: 800 });
      // Ara ortalamalar kuruşun yüzde birine yuvarlanır
      expect(Math.abs(product.avg_cost_x100 - 80_000)).toBeLessThan(5);
    }
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
  it('mal eksildiyse iptal bütünüyle reddedilir', async () => {
    const id = await addProduct(db);
    const purchase = await buy(id);
    await createSale(db, { items: [{ productId: id, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 3000 }] });
    await expect(cancelPurchase(db, purchase)).rejects.toThrow('iptal edilemez');
    expect(await left(id)).toEqual([[day(10), 'A', 1000], [day(40), 'B', 3000]]);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
});

describe('ürün formunda SKT', () => {
  const form = { ...emptyForm(DEFAULT_SETTINGS), name: 'Süt', sale: '30', purchase: '20' };
  it('başlangıç stoku tarihi ve parti numarasıyla açılır', async () => {
    const { input, errors } = readForm({ ...form, initial: '5', trackExpiry: true, alertDays: '3', initialExpiry: '31.12.2030', initialBatch: 'L1' });
    expect(errors).toEqual({});
    const id = await createProduct(db, input);
    expect(await left(id)).toEqual([['2030-12-31', 'L1', 5000]]);
    const product = (await getProduct(db, id))!;
    expect(product).toMatchObject({ track_expiry: 1, expiry_alert_days: 3 });
    expect(readForm(formFromProduct(product, [])).input).toMatchObject({ trackExpiry: true, expiryAlertDays: 3, initialExpiry: null });
  });
  it('gizli alanlardaki metin kayda geçmez; hatalı tarih ve süre işaretlenir', () => {
    expect(readForm({ ...form, initial: '5', initialExpiry: '99', alertDays: 'x' })).toMatchObject({ errors: {}, input: { initialExpiry: null, expiryAlertDays: null, trackExpiry: false } });
    expect(readForm({ ...form, trackExpiry: true, initialExpiry: '99' }).errors).toEqual({});
    expect(Object.keys(readForm({ ...form, initial: '5', trackExpiry: true, initialExpiry: '99', alertDays: '1,5' }).errors).sort()).toEqual(['alertDays', 'initialExpiry']);
    expect(readForm({ ...form, trackExpiry: true, alertDays: '0' }).input.expiryAlertDays).toBe(0);
  });
});

it('FIFO maliyeti etkin şubenin ilk partisidir', async () => {
  const id = await addProduct(db, {});
  await createPurchase(db, { items: [{ productId: id, quantity: 1000, unitPrice: 100, expiryDate: day(1) }, { productId: id, quantity: 1000, unitPrice: 300, expiryDate: day(9) }], paymentMethod: 'cash' });
  const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
  await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 1000 }] });
  expect(await getFifoCost(db, id)).toBe(30_000);
  await setActiveBranch(db, depot);
  expect(await getFifoCost(db, id)).toBe(10_000);
});

it('SKT etiketleri ve eksik tarih uyarısı', async () => {
  expect([-3, 0, 1, 12].map(daysLabel)).toEqual(['3 gün geçti', 'Bugün son gün', 'Yarın son gün', '12 gün kaldı']);
  expect([-1, 0, 5, 20].map((n) => expiryBadge(day(n), 14).tone)).toEqual(['danger', 'warning', 'warning', 'success']);
  expect(await confirmMissingExpiry([])).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  await confirmMissingExpiry(['A', 'A', 'B', 'C', 'D']);
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('A, B, C ve 1 ürün daha') }));
});
