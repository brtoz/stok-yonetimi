import { describe, expect, it } from 'vitest';

import { costBasis, emptyForm, formFromProduct, getFifoCost, priceProfit, readForm, vatToInput } from '@/features/products/formModel';
import { getBarcodes, getProduct } from '@/services/products';
import { createPurchase } from '@/services/purchases';
import { DEFAULT_SETTINGS } from '@/services/settings';

import { addProduct, testDb } from './helpers';

const form = { ...emptyForm(DEFAULT_SETTINGS), name: 'Süt', sale: '37,50' };

describe('ürün formu', () => {
  it('metinleri birimlere çevirir, boşları varsayılana bırakır', () => {
    const { input, errors } = readForm({ ...form, purchase: '29', vat: '1', minimum: '5' });
    expect(errors).toEqual({});
    expect(input).toMatchObject({ purchasePrice: 2900, salePrice: 3750, discountPrice: null, vatRate: 100, minimumStock: 5000, maximumStock: null });
  });
  it('hatalı alanları işaretler', () => {
    const { errors } = readForm({ ...form, name: ' ', sale: '10', discount: '10', vat: '101', initial: '1,5', minimum: '5', maximum: '4', purchase: '-1' });
    expect(Object.keys(errors).sort()).toEqual(['discount', 'initial', 'maximum', 'name', 'purchase', 'vat']);
    expect(readForm({ ...form, sale: '' }).errors.sale).toBeDefined();
    expect(readForm({ ...form, unit: 'kg', initial: '1,5' }).input.initialStock).toBe(1500);
  });
  it('KDV oranını yazıma çevirir', () => {
    expect([0, 100, 1000, 2000, 850, 1005].map(vatToInput)).toEqual(['0', '1', '10', '20', '8,5', '10,05']);
  });
  it('kayıtlı ürünü bozmadan geri okur', async () => {
    const db = await testDb();
    const id = await addProduct(db, { barcodes: ['111', '222'], discountPrice: 2505, minimumStock: 1000, maximumStock: 1_200_000, location: 'Raf 3' });
    const { input, errors } = readForm(formFromProduct((await getProduct(db, id))!, await getBarcodes(db, id)));
    expect(errors).toEqual({});
    expect(input).toMatchObject({ barcodes: ['111', '222'], purchasePrice: 2000, salePrice: 3000, discountPrice: 2505, vatRate: 2000, minimumStock: 1000, maximumStock: 1_200_000, location: 'Raf 3' });
  });
});

describe('kâr ve maliyet esası', () => {
  it('fiyat 0 iken marj yoktur; KDV ayrıştırılınca marj aynı, kâr küçüktür', () => {
    expect(priceProfit({ sale: 0, discount: null, vatRate: 2000 }, 0, 'included').margin).toBeNull();
    expect(priceProfit({ sale: 3000, discount: null, vatRate: 2000 }, 2400, 'included')).toEqual({ profit: 600, margin: 20 });
    const net = priceProfit({ sale: 3000, discount: null, vatRate: 2000 }, 2400, 'excluded');
    expect(net.profit).toBe(500);
    expect(net.margin).toBeCloseTo(20);
    expect(priceProfit({ sale: 3000, discount: 2500, vatRate: 0 }, 2000, 'included').profit).toBe(500);
  });
  it('stok varken ortalama / FIFO, yokken alış fiyatı esastır', async () => {
    const db = await testDb();
    const id = await addProduct(db, { initialStock: 10_000 });
    await createPurchase(db, { items: [{ productId: id, quantity: 10_000, unitPrice: 3000 }], paymentMethod: 'cash' });
    const product = (await getProduct(db, id))!;
    const fifo = await getFifoCost(db, id);
    expect(costBasis(product, 3000, 'average', fifo).unitCost).toBe(2500);
    expect(costBasis(product, 3000, 'fifo', fifo).unitCost).toBe(2000);
    expect(costBasis({ ...product, stock_quantity: 0 }, 3000, 'fifo', null).unitCost).toBe(3000);
    expect(costBasis(undefined, 1500, 'average').unitCost).toBe(1500);
  });
});
