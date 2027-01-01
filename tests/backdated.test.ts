import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import type { PosRow } from '@/features/pos/parse';
import { getDayDetail, getUnits, importTransactions, syncBackdated } from '@/features/pos/service';
import { BACKDATE_NOW, momentOf, readMoment, saleLinkParams } from '@/features/transactions/moment';
import { listRecentOperations } from '@/features/transactions/queries';
import { getBusyTimes, getReorder, getStockHistory } from '@/services/analysis';
import { buildDayEnd, closeDay, getClosing } from '@/services/dayEnd';
import { getDashboard, getSalesSummary } from '@/services/reports';
import { cancelSale, createSale, earliestSaleDay, getBackdateWarnings, getSale, getSaleItems, listSales } from '@/services/sales';
import { adjustStock, getBranchStock, listMovements, saveStockCount, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
let id: number;
const time = (day: string, clock = '12:00') => new Date(`${day}T${clock}:00`).getTime();
const go = (day: string, clock?: string) => vi.setSystemTime(time(day, clock));
const sell = (at?: number, quantity = 1000, patch: Partial<Parameters<typeof createSale>[1]> = {}) =>
  createSale(db, { at, items: [{ productId: id, quantity, unitPrice: 3000 }], payments: [{ method: 'credit_card', amount: (quantity * 3000) / 1000 }], ...patch });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  go('2026-12-01');
  db = await testDb();
  id = await addProduct(db, { initialStock: 10_000 });
});
afterEach(() => { vi.useRealTimers(); });

describe('geriye dönük satış', () => {
  it('gün ve saat istenen ana, kayıt zamanı ve stok hareketi bugüne yazılır', async () => {
    go('2026-12-28', '10:00'); await sell();
    go('2026-12-31', '15:30');
    const late = await sell(time('2026-12-28', '09:15'), 2000);
    expect(await getSale(db, late)).toMatchObject({ sale_day: '2026-12-28', sale_at: time('2026-12-28', '09:15'), created_at: time('2026-12-31', '15:30'), transaction_number: 'S20261228-0002' });
    expect((await listMovements(db, { productId: id }))[0]).toMatchObject({ movement_type: 'sale', day: '2026-12-31', created_at: time('2026-12-31', '15:30'), stock_after: 7000, description: '28 Aralık 2026 satışı, sonradan girildi' });
    expect(await verifyStockIntegrity(db)).toEqual([]);
    expect((await getSale(db, await sell()))!.transaction_number).toBe('S20261231-0001');
    expect((await getSale(db, await sell(time('2026-12-28'))))!.transaction_number).toBe('S20261228-0003');
  });
  it('gelecek, çok eski ve geçersiz an reddedilir; hiçbir şey yazılmaz', async () => {
    go('2026-12-31', '15:30');
    await expect(sell(time('2026-12-31', '15:31'))).rejects.toThrow('ileri');
    await expect(sell(time('2025-12-30', '23:59'))).rejects.toThrow('1 yıl');
    await expect(sell(Number.NaN)).rejects.toThrow('geçersiz');
    expect(await listSales(db)).toEqual([]);
    expect(earliestSaleDay()).toBe('2025-12-31');
    await sell(time('2025-12-31', '00:00'));
    await sell(Date.now());
  });
  it('maliyet kayıt anındaki maliyettir; rapor ve yoğun saat satış gününe bakar', async () => {
    go('2026-12-20'); await adjustStock(db, { productId: id, type: 'manual_in', quantity: 10_000, unitCost: 4000 });
    go('2026-12-31');
    const late = await sell(time('2026-12-14', '09:40'));
    expect((await getSaleItems(db, late))[0].cost_total).toBe(3000);
    const on = (day: string) => getSalesSummary(db, { from: day, to: day });
    expect((await on('2026-12-14')).netSales).toBe(3000);
    expect((await on('2026-12-31')).netSales).toBe(0);
    const busy = await getBusyTimes(db, { from: '2026-12-14', to: '2026-12-31' });
    expect(busy.hours.filter((h) => h.count).map((h) => h.hour)).toEqual([9]);
    expect(busy.weekdays[0]).toMatchObject({ count: 1, total: 3000 });
  });
  it('stok günleri: ürün, satışın kaydedildiği değil yapıldığı gün satışta sayılır', async () => {
    const empty = await addProduct(db, { name: 'Ekmek' });
    await db.run("INSERT INTO settings (key, value) VALUES ('allowNegativeStock', 'true') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    go('2026-12-20');
    await createSale(db, { at: time('2026-12-10'), items: [{ productId: empty, quantity: 2000, unitPrice: 100 }], payments: [{ method: 'cash', amount: 200 }] });
    expect((await getStockHistory(db, { from: '2026-12-08', to: '2026-12-12' })).get(empty)).toEqual({ stockDays: 0, availableDays: 1 });
    expect((await getStockHistory(db, { from: '2026-12-19', to: '2026-12-20' })).get(empty)).toEqual({ stockDays: 0, availableDays: 0 });
    expect((await getStockHistory(db, { from: '2026-12-08', to: '2026-12-20', branchId: 1 })).get(empty)).toEqual({ stockDays: 0, availableDays: 1 });
    expect((await getReorder(db, { window: 12, targetDays: 7 })).find((r) => r.id === empty)).toMatchObject({ sold: 2000, availableDays: 1, dailyRate: 2000 });
  });
  it('listeler: geçmiş satış anına, son işlemler kayıt anına göre sıralanır', async () => {
    go('2026-12-30'); const normal = await sell();
    go('2026-12-31'); const late = await sell(time('2026-12-28', '09:15'));
    expect((await listSales(db)).map((s) => s.id)).toEqual([normal, late]);
    expect((await listSales(db, { limit: 1, offset: 1 })).map((s) => s.id)).toEqual([late]);
    const [first, second] = await listRecentOperations(db, 5);
    expect(first).toMatchObject({ ref_id: late, at: time('2026-12-31'), detail: '28.12.2026 satışı · Çikolata' });
    expect(second).toMatchObject({ ref_id: normal, detail: 'Çikolata' });
  });
  it('kapanmış günün arşivi değişmez, yeni revizyon satışı içerir', async () => {
    go('2026-12-28', '20:00');
    const first = await closeDay(db, '2026-12-28');
    go('2026-12-31');
    const at = time('2026-12-28', '18:00');
    expect(await getBackdateWarnings(db, { at, branchId: 1, productIds: [id] })).toEqual({ closed: 'all', counted: [] });
    expect((await getBackdateWarnings(db, { at: time('2026-12-27'), branchId: 1, productIds: [id] })).closed).toBeNull();
    await sell(at);
    expect((await getClosing(db, first))!.data.summary.netSales).toBe(0);
    expect((await buildDayEnd(db, '2026-12-28')).summary.netSales).toBe(3000);
    expect((await getClosing(db, await closeDay(db, '2026-12-28')))).toMatchObject({ revision: 2, data: { summary: { netSales: 3000 } } });
    await closeDay(db, '2026-12-26', undefined, 1);
    expect((await getBackdateWarnings(db, { at: time('2026-12-26'), branchId: 1, productIds: [] })).closed).toBe('branch');
    expect((await getBackdateWarnings(db, { at: time('2026-12-26'), branchId: 2, productIds: [] })).closed).toBeNull();
  });
  it('satıştan sonra eksik sayılan ürün bildirilir', async () => {
    go('2026-12-29'); await saveStockCount(db, { lines: [{ productId: id, systemQuantity: 10_000, countedQuantity: 9000 }] });
    go('2026-12-31');
    const names = async (day: string) => (await getBackdateWarnings(db, { at: time(day), branchId: 1, productIds: [id] })).counted;
    expect(await names('2026-12-28')).toEqual(['Çikolata']);
    expect(await names('2026-12-30')).toEqual([]);
  });
});

describe('geriye dönük satış ve POS', () => {
  const row = (patch: Partial<PosRow> = {}): PosRow => ({ line: 1, number: null, day: '2026-12-28', minutes: 680, amount: 3000, group: 'card', rawMethod: null, ...patch } as PosRow);
  it('"uygulamada yok" satırı, satış eklenince kendiliğinden eşleşir', async () => {
    go('2026-12-31');
    await importTransactions(db, { rows: [row(), row({ number: '555', minutes: null, amount: 6000 })], type: 'pos', source: 'csv' });
    expect((await getDayDetail(db, '2026-12-28', 1))!.counts).toMatchObject({ missing_in_app: 2 });
    await sell(time('2026-12-28', '11:20'));
    await sell(time('2026-12-28', '20:00'), 2000, { payments: [{ method: 'credit_card', amount: 6000, reference: '555' }] });
    expect(await getDayDetail(db, '2026-12-28', 1)).toMatchObject({ difference: 0, counts: { matched: 2, unresolved: 0 } });
  });
  it('gün açılmadan da eşleşir: uyarı sayısı satış eklenince düşer', async () => {
    go('2026-12-31');
    await importTransactions(db, { rows: [row(), row({ line: 2, minutes: 900, amount: 9000 })], type: 'pos', source: 'csv' });
    await sell(time('2026-12-28', '11:20'));
    await syncBackdated(db);
    expect((await getDashboard(db)).unresolvedPos).toBe(1);
  });
  it('sonradan iptal: satış kendi gününde, iptal iptal gününde görünür; aynı gün iptal iki yönde de görünmez', async () => {
    go('2026-12-31', '15:00');
    const late = await sell(time('2026-12-28', '11:20'));
    const today = await sell(time('2026-12-31', '09:00'));
    await cancelSale(db, late); await cancelSale(db, today);
    const units = async (day: string) => (await getUnits(db, day, 1)).map((u) => [u.key, u.amount]);
    expect(await units('2026-12-28')).toEqual([[`sale:${late}:card`, 3000]]);
    expect(await units('2026-12-31')).toEqual([[`cancel:${late}:card`, -3000]]);
    expect(await getBranchStock(db, id, 1)).toBe(10_000);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
});

describe('satış zamanı alanı', () => {
  beforeEach(() => go('2026-12-31', '15:30'));
  it('boşsa şimdi; geçmiş gün saat ister; ileri saat reddedilir', () => {
    expect(readMoment(BACKDATE_NOW)).toEqual({ past: false, at: undefined, error: null });
    expect(readMoment({ day: '2026-12-31', time: '' })).toMatchObject({ past: false, at: undefined });
    expect(readMoment({ day: '2026-12-28', time: '' })).toMatchObject({ past: true, at: undefined, error: expect.stringContaining('saat') });
    expect(readMoment({ day: '2026-12-28', time: '9:15' })).toEqual({ past: true, at: time('2026-12-28', '09:15'), error: null });
    expect(readMoment({ day: '', time: '09:15' }).at).toBe(time('2026-12-31', '09:15'));
    expect(readMoment({ day: '', time: '15:31' })).toMatchObject({ at: undefined, error: expect.stringContaining('ileri') });
    expect(readMoment({ day: '2026-12-28', time: '25:00' }).error).toBeTruthy();
    expect(readMoment({ day: '2025-12-30', time: '10:00' }).error).toContain('1 yıl');
  });
  it('mutabakat bağlantısı geri okunur', () => {
    const params = saleLinkParams({ day: '2026-12-28', branchId: 2, minutes: 9 * 60 + 5, amount: 3000, group: 'card', number: '555' });
    expect(momentOf(params)).toEqual({ moment: { day: '2026-12-28', time: '09:05' }, expected: { day: '2026-12-28', branchId: 2, amount: 3000, method: 'credit_card', reference: '555', timeMissing: false } });
    expect(momentOf(saleLinkParams({ day: '2026-12-28', branchId: 1, minutes: null, amount: 3000, group: null, number: null })))
      .toEqual({ moment: { day: '2026-12-28', time: '' }, expected: { day: '2026-12-28', branchId: 1, amount: 3000, method: undefined, reference: undefined, timeMissing: true } });
    expect(momentOf({})).toEqual({ moment: BACKDATE_NOW });
    expect(momentOf({ day: 'x', expected: 'y' })).toEqual({ moment: BACKDATE_NOW });
  });
});
