import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { importTransactions } from '@/features/pos/service';
import { addDays, toDay } from '@/lib/dates';
import { saveBranch, transferStock } from '@/services/branches';
import { closeDay } from '@/services/dayEnd';
import {
  clearNotifications, collectNotifications, countUnread, listNotifications, markNotificationsRead, maskTime, MAX_DAY_ENDS, MAX_DIGESTS,
  parseTimeText, planNotifications, saveNotificationSettings, summarize, timeOn,
} from '@/services/notifications';
import { getProduct, updateProduct } from '@/services/products';
import { createPurchase } from '@/services/purchases';
import { cancelSale, createSale } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => { db = await testDb(); });
const today = toDay();
const day = (n: number) => addDays(today, n);
const noon = timeOn(today, '12:00');
const collect = (now = noon) => collectNotifications(db, now);
const kinds = async (now?: number) => (await collect(now)).map((n) => n.kind);
const buy = (productId: number, quantity: number, expiryDate: string | null = null, unitPrice = 100) =>
  createPurchase(db, { items: [{ productId, quantity, unitPrice, expiryDate }], paymentMethod: 'cash', paidAmount: 0 });
const sell = (productId: number, quantity: number) =>
  createSale(db, { items: [{ productId, quantity, unitPrice: 1000 }], payments: [{ method: 'cash', amount: quantity }] });
const enable = () => updateSettings(db, { notificationsEnabled: true });

describe('durum bildirimleri', () => {
  it('kritik stok bir kez bildirilir; stok yenilenip yeniden azalınca tekrar bildirilir', async () => {
    const id = await addProduct(db, { minimumStock: 5000, initialStock: 10_000 });
    expect(await kinds()).toEqual([]);
    await sell(id, 6000);
    expect(await kinds()).toEqual(['critical']);
    await sell(id, 1000);
    expect(await kinds()).toEqual([]);
    await buy(id, 10_000);
    expect(await kinds()).toEqual([]);
    expect(await countUnread(db)).toBe(0);
    await sell(id, 10_000);
    expect(await kinds()).toEqual(['critical']);
    await sell(id, 3000);
    expect(await kinds()).toEqual(['out']);
    expect(await listNotifications(db, 10)).toHaveLength(3);
  });
  it('hiç stok girilmemiş ve pasif ürün "bitti" sayılmaz', async () => {
    await addProduct(db, { minimumStock: 5000 });
    const passive = await addProduct(db, { name: 'Pasif', initialStock: 1000 });
    await sell(passive, 1000);
    await db.run('UPDATE products SET is_active = 0 WHERE id = ?', [passive]);
    expect(await kinds()).toEqual([]);
  });
  it('temizlenen liste, durum sürerken yeniden dolmaz; durum yinelenince yeniden bildirir', async () => {
    const id = await addProduct(db, { initialStock: 1000 });
    const sale = await sell(id, 1000);
    expect(await kinds()).toEqual(['out']);
    await clearNotifications(db);
    expect(await kinds()).toEqual([]);
    expect(await listNotifications(db, 10)).toEqual([]);
    await cancelSale(db, sale);
    await collect();
    await sell(id, 1000);
    expect(await kinds()).toEqual(['out']);
  });
  it('kapalı tür kaydedilmez; açılınca süren durum listeye yazılır ama yeni olay sayılmaz', async () => {
    await updateSettings(db, { notifyOut: false });
    const id = await addProduct(db, { initialStock: 1000 });
    await sell(id, 1000);
    expect(await kinds()).toEqual([]);
    await saveNotificationSettings(db, { notifyOut: true }, noon);
    expect(await kinds()).toEqual([]);
    expect(await countUnread(db)).toBe(1);
    await saveNotificationSettings(db, { notifyOut: false }, noon);
    await saveNotificationSettings(db, { notifyOut: true }, noon);
    expect(await listNotifications(db, 10)).toHaveLength(1);
  });
  it('değişiklik yoksa hiç yazmaz (dinleyici döngüye girmez)', async () => {
    const id = await addProduct(db, { minimumStock: 5000, initialStock: 1000 });
    await buy(id, 1000, day(3));
    await collect();
    const calls: string[] = [];
    const spy: Db = { ...db, run: (sql, p) => { calls.push(sql); return db.run(sql, p); }, tx: (fn) => { calls.push('tx'); return db.tx(fn); } };
    expect(await collectNotifications(spy, noon)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('SKT', () => {
  it('yaklaşan ve bugün dolan ayrı bildirilir; parti bölünse de tekrarlanmaz; kaçırılan gün sonradan kaydedilir', async () => {
    const id = await addProduct(db, {});
    await buy(id, 4000, day(10));
    await buy(id, 4000, day(60));
    expect(await kinds()).toEqual(['expiry_soon']);
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 1000 }] });
    expect(await kinds()).toEqual([]);
    expect(await kinds(timeOn(day(10), '12:00'))).toEqual(['expiry_today']);
    expect(await kinds(timeOn(day(11), '12:00'))).toEqual([]);

    const other = await addProduct(db, { name: 'Ayran' });
    await buy(other, 1000, day(2));
    const missed = await collect(timeOn(day(4), '12:00'));
    expect(missed.find((n) => n.title === 'Ayran: SKT geçti')).toMatchObject({ kind: 'expiry_today', route: '/expiry?status=expired' });
  });
  it('ürünün kendi uyarı süresi genel sürenin önündedir', async () => {
    const id = await addProduct(db, { expiryAlertDays: 3 });
    await buy(id, 1000, day(10));
    expect(await kinds()).toEqual([]);
    expect(await kinds(timeOn(day(7), '12:00'))).toEqual(['expiry_soon']);
  });
});

describe('gün sonu, POS, fiyat', () => {
  it('gün sonu saati gelince kaydedilir, gün kapatılınca kapanır', async () => {
    const late = timeOn(today, '21:30');
    expect(await kinds()).toEqual([]);
    expect(await kinds(late)).toEqual(['day_end']);
    await closeDay(db, today);
    await collect(late);
    expect(await countUnread(db)).toBe(0);
    expect(await kinds(late)).toEqual([]);
  });
  it('dünkü satışların gün sonu ertesi gün sorulur; satışsız gün sorulmaz', async () => {
    const tomorrow = timeOn(day(1), '08:00');
    expect(await kinds(tomorrow)).toEqual([]);
    const id = await addProduct(db, { initialStock: 5000 });
    await sell(id, 1000);
    expect(await kinds(tomorrow)).toEqual(['day_end']);
  });
  it('eşleşmeyen POS günü bir kez bildirilir', async () => {
    await importTransactions(db, { type: 'pos', source: 'csv', rows: [{ line: 1, day: today, minutes: 600, amount: 5000, number: '1', group: 'card', rawMethod: null }] });
    const [event] = await collect();
    expect(event).toMatchObject({ kind: 'pos', route: `/pos/${today}?branch=1` });
    expect(await kinds()).toEqual([]);
  });
  it('fiyat bildirimi açılmadan önceki değişiklikler gönderilmez, ilk kayıt fiyat değişikliği sayılmaz', async () => {
    const input = { name: 'Çikolata', barcodes: [], unit: 'adet' as const, purchasePrice: 2000, salePrice: 3000, vatRate: 2000, minimumStock: 0 };
    const id = await addProduct(db);
    await updateProduct(db, id, { ...input, salePrice: 3500 });
    await saveNotificationSettings(db, { notifyPrice: true }, noon);
    expect(await kinds()).toEqual([]);
    await addProduct(db, { name: 'Yeni' });
    await updateProduct(db, id, { ...input, salePrice: 4000, discountPrice: 3800 });
    expect((await collect()).map((n) => n.body)).toEqual(['Satış fiyatı ₺35,00 → ₺40,00', 'İndirimli fiyat yok → ₺38,00']);
    expect(await kinds()).toEqual([]);
    expect((await getProduct(db, id))!.sale_price).toBe(4000);
  });
});

describe('gruplama', () => {
  it('tek olay kendi metniyle, çok olay tek özetle gönderilir; saatli türler anında gönderilmez', async () => {
    const ids = [];
    for (let i = 1; i <= 6; i++) ids.push(await addProduct(db, { name: `Ürün ${i}`, minimumStock: 2000, initialStock: 5000 }));
    await buy(ids[0], 1000, day(2));
    await adjustStock(db, { productId: ids[0], type: 'manual_out', quantity: 6000 });
    const one = await collect();
    expect(summarize(one)).toMatchObject({ title: 'Ürün 1 stokta bitti', route: `/product/${ids[0]}`, ids: [one[0].id] });
    for (const id of ids.slice(1)) await adjustStock(db, { productId: id, type: 'manual_out', quantity: 4000 });
    expect(summarize(await collect())).toMatchObject({ title: '5 ürün kritik seviyede', body: 'Ürün 2, Ürün 3, Ürün 4, Ürün 5 ve 1 ürün daha', route: '/products?stock=critical' });
    await buy(ids[0], 5000, day(3));
    expect(summarize(await collect())).toBeNull();
    const all = await listNotifications(db, 20);
    expect(summarize(all)).toMatchObject({ title: '6 yeni bildirim', body: '1 ürün stokta bitti, 5 ürün kritik seviyede.', route: '/notifications' });
  });
});

describe('önceden planlanan bildirimler', () => {
  it('bildirimler kapalıyken plan boştur', async () => {
    expect(await planNotifications(db, noon)).toEqual([]);
  });
  it('SKT için günde tek özet; saati geçen gün planlanmaz; plan yinelenince aynı kalır', async () => {
    await enable();
    await updateSettings(db, { notifyDayEnd: false });
    const [a, b] = [await addProduct(db, { name: 'Süt' }), await addProduct(db, { name: 'Ayran' })];
    await buy(a, 1000, day(5));
    await buy(b, 1000, day(5));
    await buy(b, 1000, day(19));
    await buy(b, 1000, today);
    const plan = await planNotifications(db, noon);
    expect(plan.map((p) => [p.id, p.at, p.route])).toEqual([[`digest:${day(5)}`, timeOn(day(5), '09:00'), '/expiry'], [`digest:${day(19)}`, timeOn(day(19), '09:00'), '/expiry?status=today']]);
    expect(plan[0].body).toBe('Bugün dolan: Ayran, Süt. Yaklaşan: Ayran.');
    expect(await planNotifications(db, noon)).toEqual(plan);
    expect((await planNotifications(db, timeOn(today, '08:00')))[0]).toMatchObject({ id: `digest:${today}`, title: 'Ayran: SKT bugün doluyor' });
  });
  it('kapatılan gün için gün sonu hatırlatması düşer', async () => {
    await enable();
    const ids = async () => (await planNotifications(db, noon)).map((p) => p.id);
    expect(await ids()).toHaveLength(MAX_DAY_ENDS);
    expect(await ids()).toContain(`dayend:${today}`);
    await closeDay(db, today);
    expect(await ids()).not.toContain(`dayend:${today}`);
    expect(await ids()).toContain(`dayend:${day(1)}`);
  });
  it('POS hatırlatması kullanıcı kaydı görene kadar sürer', async () => {
    await enable();
    await updateSettings(db, { notifyDayEnd: false });
    await importTransactions(db, { type: 'pos', source: 'csv', rows: [{ line: 1, day: today, minutes: 600, amount: 5000, number: '1', group: 'card', rawMethod: null }] });
    const [event] = await collect();
    expect(await planNotifications(db, noon)).toMatchObject([{ id: `digest:${day(1)}`, channel: 'pos', route: event.route }]);
    await markNotificationsRead(db, [event.id]);
    expect(await planNotifications(db, noon)).toEqual([]);
  });
  it('bekleyen bildirim sayısı iOS sınırının altında kalır', async () => {
    await enable();
    const id = await addProduct(db, { expiryAlertDays: 0 });
    for (let i = 1; i <= 50; i++) await buy(id, 1000, day(i));
    expect(await planNotifications(db, noon)).toHaveLength(MAX_DIGESTS + MAX_DAY_ENDS + 1);
    expect(MAX_DIGESTS + MAX_DAY_ENDS + 1).toBeLessThan(64);
  });
});

it('saat girişi', () => {
  expect(['9:00', '09.05', '0930', '21', '930', '24:00', '9:60', '', 'abc'].map(parseTimeText)).toEqual(['09:00', '09:05', '09:30', '21:00', '09:30', null, null, null, null]);
  expect(['09', '093', '0930', '930', '9.3', '21:00'].map(maskTime)).toEqual(['09', '09:3', '09:30', '9:30', '9:3', '21:00']);
});
