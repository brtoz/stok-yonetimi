import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it } from 'vitest';

import { createDb } from '@/db/createDb';
import { migrate, SCHEMA_VERSION } from '@/db/schema';
import type { Db } from '@/db/types';
import { addDays, maskDay, parseDayText, toDay } from '@/lib/dates';
import { listExpiring, listBatches, updateBatch } from '@/services/batches';
import { getStockByBranch, listBranches, saveBranch, setActiveBranch, setBranchActive, transferStock } from '@/services/branches';
import { buildDayEnd, closeDay } from '@/services/dayEnd';
import { getProduct } from '@/services/products';
import { cancelPurchase, createPurchase } from '@/services/purchases';
import { getSalesSummary, getStockReport } from '@/services/reports';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, saveStockCount, verifyStockIntegrity } from '@/services/stock';
import { importTransactions, getDayDetail } from '@/features/pos/service';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => { db = await testDb(); });
const day = (n: number) => addDays(toDay(), n);
const buy = (productId: number, quantity: number, unitPrice: number, expiryDate: string | null = null, extra = {}) =>
  createPurchase(db, { items: [{ productId, quantity, unitPrice, expiryDate, batchNumber: expiryDate && `L${expiryDate.slice(5)}` }], paymentMethod: 'cash', paidAmount: 0, ...extra });
const sell = (productId: number, quantity: number, extra = {}) =>
  createSale(db, { items: [{ productId, quantity, unitPrice: 1000 }], payments: [{ method: 'cash', amount: quantity }], ...extra });
const left = async (id: number, branch?: number) => (await listBatches(db, id, branch)).map((b) => [b.expiry_date, b.remaining]);
const sound = async () => expect(await verifyStockIntegrity(db)).toEqual([]);

describe('V1 → V2 yükseltmesi', () => {
  it('mevcut veriyi Merkez şubesine taşır, toplamlar ve arşiv korunur', async () => {
    const sqlite = new DatabaseSync(':memory:');
    const raw = {
      exec: async (sql: string) => void sqlite.exec(sql),
      run: async (sql: string, p: (string | number | null)[]) => { const r = sqlite.prepare(sql).run(...p); return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
      all: async <T>(sql: string, p: (string | number | null)[]) => sqlite.prepare(sql).all(...p) as T[],
    };
    await migrate(raw, 1);
    sqlite.exec(`
      INSERT INTO products (id, name, search_name, unit, purchase_price, sale_price, vat_rate, stock_quantity, avg_cost_x100, created_at, updated_at) VALUES (1,'Süt','sut','adet',100,200,0,3000,10000,1,1), (2,'Boş','bos','adet',100,200,0,0,0,1,1);
      INSERT INTO stock_movements (id, product_id, movement_type, quantity, unit_cost_x100, cost_total, stock_after, day, created_at) VALUES (1,1,'manual_in',4000,10000,400,4000,'2026-01-01',1), (2,1,'waste',-1000,10000,100,3000,'2026-01-02',2);
      INSERT INTO product_batches (product_id, movement_id, quantity, remaining, unit_cost_x100, created_at) VALUES (1,1,4000,3000,10000,1);
      INSERT INTO sales (id, transaction_number, subtotal, discount_amount, total_amount, sale_day, sale_at, created_at) VALUES (1,'S1',500,0,500,'2026-01-02',1,1);
      INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, discount_amount, total_price, vat_rate, unit_cost_snapshot_x100, cost_total) VALUES (1,1,'Süt',1000,500,0,500,0,10000,100);
      INSERT INTO sale_payments (sale_id, payment_method, amount) VALUES (1,'cash',500);
      INSERT INTO day_closings (day, revision, time_zone, range_start, range_end, payload, note, created_at) VALUES ('2026-01-02',2,'X',1,2,'{}','not',3);
      INSERT INTO reconciliation_days (day, difference_reason, notes, updated_at) VALUES ('2026-01-02','other','n',1);`);
    await migrate(raw);
    const v2 = createDb(raw, () => {});
    expect((await v2.get<{ user_version: number }>('PRAGMA user_version'))!.user_version).toBe(SCHEMA_VERSION);
    expect(await verifyStockIntegrity(v2)).toEqual([]);
    expect(await getProduct(v2, 1)).toMatchObject({ stock_quantity: 3000, branch_stock: 3000 });
    expect(await getSalesSummary(v2, { from: '2026-01-01', to: '2026-01-03', branchId: 1 })).toMatchObject({ netSales: 500 });
    expect(await v2.get('SELECT day, branch_id, revision, note FROM day_closings')).toMatchObject({ branch_id: 0, revision: 2, note: 'not' });
    expect(await v2.get('SELECT branch_id, notes FROM reconciliation_days')).toMatchObject({ branch_id: 1, notes: 'n' });
    expect(await v2.all('SELECT branch_stock_after AS s FROM stock_movements ORDER BY id')).toEqual([{ s: 4000 }, { s: 3000 }]);
    await expect(v2.run('UPDATE stock_movements SET quantity = 1')).rejects.toThrow();
    expect(await v2.all('PRAGMA foreign_key_check')).toEqual([]);
  });
});

describe('parti ve SKT', () => {
  it('önce SKT\'si yakın olan çıkar; tarihsizler en sona kalır', async () => {
    const id = await addProduct(db, {});
    await buy(id, 2000, 100, day(30));
    await buy(id, 2000, 100, day(5));
    await buy(id, 2000, 100);
    await sell(id, 3000);
    expect(await left(id)).toEqual([[day(30), 1000], [null, 2000]]);
    await sound();
  });
  it('iptal ve parçalı iade, malı kendi SKT\'siyle geri getirir', async () => {
    const id = await addProduct(db, {});
    await buy(id, 2000, 100, day(5));
    await buy(id, 2000, 100, day(30));
    const first = await sell(id, 3000);
    await cancelSale(db, first);
    const total = async () => { const m = new Map<string | null, number>(); for (const [d, q] of await left(id)) m.set(d as string | null, (m.get(d as string | null) ?? 0) + (q as number)); return [...m]; };
    expect(await total()).toEqual([[day(5), 2000], [day(30), 2000]]);
    const sale = await sell(id, 3000);
    const [{ id: item }] = await getSaleItems(db, sale);
    const giveBack = () => createReturn(db, { saleId: sale, items: [{ saleItemId: item, quantity: 1000, restockable: true }], refundMethod: 'cash' });
    await giveBack(); await giveBack();
    expect(await total()).toEqual([[day(5), 2000], [day(30), 1000]]);
    await giveBack();
    expect(await total()).toEqual([[day(5), 2000], [day(30), 2000]]);
    await sound();
  });
  it('uyarı süresi ürüne özel olabilir; bugün dolan satılabilir sayılır', async () => {
    const a = await addProduct(db, { name: 'A' });
    const b = await addProduct(db, { name: 'B', expiryAlertDays: 3 });
    for (const id of [a, b]) for (const n of [-1, 0, 3, 10, 40]) await buy(id, 1000, 100, day(n));
    expect((await listExpiring(db)).map((e) => [e.product_name, e.days, e.status])).toEqual([
      ['A', -1, 'expired'], ['B', -1, 'expired'], ['A', 0, 'today'], ['B', 0, 'today'], ['A', 3, 'soon'], ['B', 3, 'soon'], ['A', 10, 'soon'],
    ]);
  });
  it('seçilen parti fireye ayrılır; partiden fazlası çıkarılamaz', async () => {
    const id = await addProduct(db, {});
    await buy(id, 2000, 100, day(-2));
    await buy(id, 2000, 100, day(-5));
    const batch = (await listBatches(db, id)).find((b) => b.expiry_date === day(-2))!;
    await expect(adjustStock(db, { productId: id, type: 'waste', quantity: 3000, batchId: batch.id })).rejects.toThrow('partide');
    await adjustStock(db, { productId: id, type: 'waste', quantity: 2000, batchId: batch.id });
    expect(await left(id)).toEqual([[day(-5), 2000]]);
    await sound();
  });
  it('partinin bir kısmına SKT yazılınca parti bölünür', async () => {
    const id = await addProduct(db, { initialStock: 5000 });
    const [batch] = await listBatches(db, id);
    await updateBatch(db, batch.id, { expiryDate: day(9), batchNumber: ' L1 ', quantity: 2000 });
    expect(await left(id)).toEqual([[day(9), 2000], [null, 3000]]);
    await expect(updateBatch(db, batch.id, { expiryDate: '2026-02-30' })).rejects.toThrow('geçersiz');
    await sound();
  });
  it('alış iptali yalnızca o alışın partisini geri alır', async () => {
    const id = await addProduct(db, {});
    await buy(id, 1000, 100, day(3));
    const purchase = await buy(id, 1000, 300, day(50));
    await cancelPurchase(db, purchase);
    expect(await left(id)).toEqual([[day(3), 1000]]);
    expect((await getProduct(db, id))!.avg_cost_x100).toBe(10_000);
    await sound();
  });
  it('SKT metni', () => {
    expect([maskDay('311227'), maskDay('31'), maskDay('31/12/2027')]).toEqual(['31.12.27', '31', '31.12.2027']);
    expect(['31.12.27', '31122027', '12.27', '1227', '2.2028', '31.02.27', '13.27', '', '31.12.227'].map(parseDayText))
      .toEqual(['2027-12-31', '2027-12-31', '2027-12-31', '2027-12-31', '2028-02-29', null, null, null, null]);
  });
});

describe('şubeler', () => {
  let depot: number;
  beforeEach(async () => { depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' }); });
  it('transfer SKT ve maliyeti taşır; toplam ve ortalama değişmez', async () => {
    for (const costMethod of ['average', 'fifo'] as const) {
      await updateSettings(db, { costMethod });
      const id = await addProduct(db, { name: costMethod });
      await buy(id, 2000, 100, day(5));
      await buy(id, 2000, 333, day(9));
      const before = (await getProduct(db, id))!;
      await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 3000 }] });
      expect(await left(id, depot)).toEqual([[day(5), 2000], [day(9), 1000]]);
      expect(await getProduct(db, id)).toMatchObject({ stock_quantity: 4000, branch_stock: 1000, avg_cost_x100: before.avg_cost_x100 });
      expect((await getStockByBranch(db, id)).map((s) => s.quantity)).toEqual([1000, 3000]);
      await transferStock(db, { fromBranchId: depot, toBranchId: 1, items: [{ productId: id, quantity: 3000 }] });
      expect((await getProduct(db, id))!.avg_cost_x100).toBe(before.avg_cost_x100);
    }
    await sound();
  });
  it('şubede olmayan mal satılamaz; eksi stok açıkken bile taşınamaz', async () => {
    const id = await addProduct(db, { initialStock: 5000 });
    await expect(sell(id, 1000, { branchId: depot })).rejects.toThrow('Depo şubesinde yetersiz stok');
    await updateSettings(db, { allowNegativeStock: true });
    await sell(id, 1000, { branchId: depot });
    await sound();
    await expect(transferStock(db, { fromBranchId: depot, toBranchId: 1, items: [{ productId: id, quantity: 1000 }] })).rejects.toThrow('yetersiz');
    // Eksi şubeye gelen malın bir kısmı önceden satılmıştır
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 3000 }] });
    expect((await listBatches(db, id, depot)).map((b) => b.remaining)).toEqual([2000]);
    await sound();
  });
  it('raporlar şubeye göre ayrılır, toplamları işletmeyi verir; iade kendi şubesine yazılır', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 4000 }] });
    await sell(id, 2000);
    const sale = await sell(id, 3000, { branchId: depot });
    await createReturn(db, { saleId: sale, items: [{ saleItemId: (await getSaleItems(db, sale))[0].id, quantity: 1000, restockable: true }], refundMethod: 'cash' });
    const today = { from: toDay(), to: toDay() };
    const net = async (branchId?: number) => (await getSalesSummary(db, { ...today, branchId })).netSales;
    expect([await net(1), await net(depot), await net()]).toEqual([2000, 2000, 4000]);
    const [m, d, all] = [await getStockReport(db, 1), await getStockReport(db, depot), await getStockReport(db)];
    expect(m.saleValue + d.saleValue).toBe(all.saleValue);
    expect((await buildDayEnd(db, toDay(), depot)).branchName).toBe('Depo');
    await closeDay(db, toDay(), undefined, depot);
    await closeDay(db, toDay());
    expect(await db.all('SELECT branch_id, revision FROM day_closings ORDER BY id')).toEqual([{ branch_id: depot, revision: 1 }, { branch_id: 0, revision: 1 }]);
    await sound();
  });
  it('her şubenin POS\'u kendi satışıyla karşılaştırılır; aynı satır iki şubede mükerrer değildir', async () => {
    const id = await addProduct(db, { initialStock: 10_000 });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity: 4000 }] });
    for (const branchId of [1, depot]) await sell(id, 1000, { branchId, payments: [{ method: 'credit_card', amount: 1000 }] });
    const row = { day: toDay(), minutes: null, number: null, amount: 1000, group: 'card' as const, rawMethod: null };
    const load = (branchId: number) => importTransactions(db, { rows: [row] as never, type: 'pos', source: 'csv', branchId });
    expect(await load(1)).toMatchObject({ added: 1 });
    expect((await buildDayEnd(db, toDay())).posDifference).toBe(0);
    expect(await load(depot)).toMatchObject({ added: 1, duplicates: 0 });
    expect(await load(depot)).toMatchObject({ added: 0, duplicates: 1 });
    expect((await getDayDetail(db, toDay(), depot))!.difference).toBe(0);
    expect((await buildDayEnd(db, toDay())).posDifference).toBe(0);
  });
  it('sayım etkin şubeyi düzeltir; stoklu veya etkin şube kapatılamaz', async () => {
    const id = await addProduct(db, { initialStock: 5000 });
    await expect(setBranchActive(db, 1, false)).rejects.toThrow('Etkin');
    await setActiveBranch(db, depot);
    await saveStockCount(db, { lines: [{ productId: id, systemQuantity: 0, countedQuantity: 2000 }] });
    expect(await getProduct(db, id)).toMatchObject({ stock_quantity: 7000, branch_stock: 2000 });
    await expect(setBranchActive(db, 1, false)).rejects.toThrow('stok var');
    await expect(saveBranch(db, { name: ' DEPO ', kind: 'branch' })).rejects.toThrow('zaten');
    expect((await listBranches(db)).map((b) => b.product_count)).toEqual([1, 1]);
    await sound();
  });
});
