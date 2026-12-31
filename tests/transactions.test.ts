import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { cashSuggestions, readCart, readDiscount, readPurchaseLine, stepQty, type CartLine } from '@/features/transactions/cart';
import { getSaleResult, listPurchaseLines, listRecentOperations } from '@/features/transactions/queries';
import { cancelPurchase, createPurchase, summarizePurchases } from '@/services/purchases';
import { cancelSale, createReturn, createSale, getSaleItems, listSales, summarizeSales } from '@/services/sales';

import { addProduct, testDb } from './helpers';

const line = (patch: Partial<CartLine> = {}): CartLine => ({
  productId: 1, name: 'Çikolata', unit: 'adet', qty: '3', price: '30,00', discount: '', discountKind: 'amount', ...patch,
});

describe('sepet formu', () => {
  it('satır ve sepet indirimini tutar veya yüzde olarak okur', () => {
    const cart = readCart([line({ discount: '10', discountKind: 'percent' }), line({ productId: 2, unit: 'kg', qty: '0,250', price: '320' })], '5', 'amount');
    expect(cart.totals).toMatchObject({ subtotal: 17_000, beforeCartDiscount: 16_100, discountTotal: 1400, total: 15_600 });
    expect(cart.valid).toBe(true);
  });
  it('geçersiz girişte kaydetmeye izin vermez', () => {
    expect(readCart([line({ qty: '1,5' })], '', 'amount').errors[1]).toContain('tam sayı');
    expect(readCart([line({ price: '-1' })], '', 'amount').valid).toBe(false);
    expect(readCart([line({ discount: '90,01' })], '', 'amount').valid).toBe(false);
    expect(readCart([line()], '101', 'percent').discountError).toBeTruthy();
    expect(readCart([], '', 'amount').valid).toBe(false);
    expect(readDiscount('abc', 'amount', 100)).toBeNull();
  });
  it('miktar adımı ve para üstü önerileri', () => {
    expect([stepQty('1', 'adet', 1), stepQty('1', 'adet', -1), stepQty('0,25', 'kg', 1)]).toEqual(['2', '1', '0,35']);
    expect(cashSuggestions(13_750)).toEqual([14_000, 15_000, 20_000, 50_000]);
    expect(cashSuggestions(20_000)).toEqual([50_000]);
  });
  it('alışta toplamdan birim fiyat bulur ve yuvarlamayı bildirir', () => {
    const base = { productId: 1, name: '', unit: 'adet', qty: '3', unitPrice: '', total: '100', basis: 'total' as const };
    expect(readPurchaseLine(base)).toMatchObject({ unitPrice: 3333, total: 10_000, rounded: true });
    expect(readPurchaseLine({ ...base, qty: '4' })).toMatchObject({ unitPrice: 2500, total: 10_000, rounded: false });
    expect(readPurchaseLine({ ...base, qty: '' }).error).toBeTruthy();
  });
});

describe('işlem listeleri', () => {
  let db: Db;
  beforeEach(async () => { db = await testDb(); });
  it('satış arama, özet, kâr ve son işlemler', async () => {
    const id = await addProduct(db, { initialStock: 10_000, barcodes: ['8690000000012'] });
    const sell = (quantity: number, reference?: string) =>
      createSale(db, { items: [{ productId: id, quantity, unitPrice: 3000 }], payments: [{ method: 'credit_card', amount: quantity * 3, reference }] });
    const first = await sell(2000, 'SLIP9');
    const second = await sell(1000);
    await cancelSale(db, second);
    await createReturn(db, { saleId: first, items: [{ saleItemId: (await getSaleItems(db, first))[0].id, quantity: 1000, restockable: false }], refundMethod: 'cash' });
    expect(await summarizeSales(db)).toEqual({ count: 2, total: 3000 });
    expect((await listSales(db, { search: 'cikolata' })).length).toBe(2);
    expect((await listSales(db, { search: 'slip9' })).map((s) => s.id)).toEqual([first]);
    expect((await listSales(db, { search: '8690000000012', returnable: true })).map((s) => s.id)).toEqual([first]);
    // Hasarlı iadenin maliyeti kârdan düşer: 3000 gelir - 4000 maliyet
    expect(await getSaleResult(db, first)).toEqual({ revenue: 3000, cost: 4000, profit: -1000 });
    expect(await getSaleResult(db, second)).toEqual({ revenue: 0, cost: 0, profit: 0 });
    expect((await listRecentOperations(db, 10)).map((o) => o.kind).sort()).toEqual(['return', 'sale', 'sale', 'sale_cancel', 'stock']);
  });
  it('alış özeti iptalleri tutara katmaz', async () => {
    const id = await addProduct(db);
    const buy = (paidAmount: number) => createPurchase(db, { items: [{ productId: id, quantity: 5000, unitPrice: 2000 }], paymentMethod: 'cash', paidAmount });
    const a = await buy(4000);
    await cancelPurchase(db, await buy(0));
    expect(await summarizePurchases(db)).toEqual({ count: 2, total: 10_000, unpaid: 6000 });
    expect(await listPurchaseLines(db, [a])).toMatchObject([{ purchase_id: a, quantity: 5000, unit: 'adet', unit_price: 2000 }]);
    expect((await listRecentOperations(db, 2)).length).toBe(2);
  });
});
