import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { statementReport } from '@/features/customers/statement';
import { parseMethod } from '@/features/pos/parse';
import { collectForRecord, getDayDetail, importTransactions } from '@/features/pos/service';
import { dayEndReport, posLines } from '@/features/reports/dayEnd';
import { loadReport } from '@/features/reports/load';
import { addDays, dayBounds, type Day } from '@/lib/dates';
import { toCsv } from '@/lib/export/csv';
import { toHtml } from '@/lib/export/pdf';
import { addOpeningDebt, anonymizeCustomer, cancelEntry, collectPayment, getBalance, getOpenDebts, getStatement, listCustomers, payBack, saveCustomer } from '@/services/customers';
import { buildDayEnd, type DayEndData } from '@/services/dayEnd';
import { saveOnce } from '@/services/drafts';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';

import { addProduct, testDb } from './helpers';

const DAY: Day = '2026-12-20';
let db: Db;
let product: number;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: dayBounds(DAY).start + 15 * 36e5 });
  db = await testDb();
  product = await addProduct(db, { initialStock: 1_000_000 });
});
afterEach(() => { vi.useRealTimers(); });
const credit = (customerId: number, amount: number, at?: number) => createSale(db, { customerId, at, items: [{ productId: product, quantity: 1000, unitPrice: amount }], payments: [{ method: 'credit', amount }] });

it('aynı anda gelen iki kayıttan yalnız biri yazılır', async () => {
  const id = await saveCustomer(db, { name: 'Ayşe' });
  const sale = () => saveOnce(db, 'taslak-1', (tx) => createSale(tx, { customerId: id, items: [{ productId: product, quantity: 1000, unitPrice: 5000 }], payments: [{ method: 'credit', amount: 5000 }] }));
  expect((await Promise.allSettled([sale(), sale()])).map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(await getBalance(db, id)).toBe(5000);
  const pay = () => collectPayment(db, { customerId: id, amount: 5000, method: 'cash' });
  expect((await Promise.allSettled([pay(), pay()])).map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  const undo = () => cancelEntry(db, 1);
  expect((await Promise.allSettled([undo(), undo()])).map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  expect(await getBalance(db, id)).toBe(5000);
});

it('geriye dönük veresiye, tahsilat iptali ve geri verilen paradan sonra borcun yaşı en eskiden başlar', async () => {
  const id = await saveCustomer(db, { name: 'Ayşe' });
  await credit(id, 3000);
  await collectPayment(db, { customerId: id, amount: 2000, method: 'cash' });
  expect((await getOpenDebts(db, id)).map((d) => [d.day, d.open])).toEqual([[DAY, 1000]]);
  const old = addDays(DAY, -100);
  await credit(id, 2500, dayBounds(old).start + 36e5);
  expect((await getOpenDebts(db, id)).map((d) => [d.day, d.open])).toEqual([[old, 500], [DAY, 3000]]);
  const extra = await collectPayment(db, { customerId: id, amount: 4000, method: 'cash', allowCredit: true });
  await payBack(db, { customerId: id, amount: 500, method: 'cash' });
  expect(await getOpenDebts(db, id)).toEqual([]);
  // Para geri verildikten sonra tahsilat iptal edilirse bütün borç geri gelir.
  expect((await cancelEntry(db, extra.id)).balance).toBe(4000);
  expect((await getOpenDebts(db, id)).reduce((n, d) => n + d.open, 0)).toBe(4000);
});

it('bilgileri silinmiş müşterinin eski satışı iptal edilince alacağı görünür, ödenince yeniden arşive döner', async () => {
  const id = await saveCustomer(db, { name: 'Ayşe', phone: '0532 000 00 00' });
  const sale = await credit(id, 1000);
  await collectPayment(db, { customerId: id, amount: 1000, method: 'cash' });
  await anonymizeCustomer(db, id);
  await cancelSale(db, sale);
  expect((await listCustomers(db)).map((c) => [c.id, c.balance])).toEqual([[id, -1000]]);
  await payBack(db, { customerId: id, amount: 1000, method: 'cash' });
  expect(await listCustomers(db)).toEqual([]);
});

it('müşteri adı dışa aktarılan dosyada formül ya da etiket olarak çalışmaz', async () => {
  const name = '=HYPERLINK("http://x";"a")<b>';
  const id = await saveCustomer(db, { name });
  await addOpeningDebt(db, { customerId: id, amount: 1000 });
  const docs = [
    (await loadReport(db, 'receivables', { from: DAY, to: DAY }, 'best')).doc,
    statementReport((await getStatement(db, id, { from: DAY, to: DAY }))!, { businessName: '', multi: false, createdAt: 0 }).doc,
  ];
  for (const doc of docs) {
    expect(toCsv(doc)).not.toMatch(/(^|;|\n)"?[=+@]/);
    expect(toHtml(doc)).not.toContain('<b>');
    expect(doc.fileName).toMatch(/^[\w-]+$/);
  }
});

describe('POS', () => {
  const row = (amount: number, rawMethod: string) => ({ line: 1, day: DAY, minutes: 600, amount, number: null, group: parseMethod(rawMethod), rawMethod });
  it('veresiye satırı ya da başka yöntemli satır tahsilat olarak yazılamaz', async () => {
    const id = await saveCustomer(db, { name: 'Ayşe' });
    await addOpeningDebt(db, { customerId: id, amount: 9000 });
    await importTransactions(db, { type: 'register', source: 'csv', rows: [row(5000, 'Veresiye'), row(4000, 'Açık hesap'), row(3000, 'Nakit')] });
    const at = dayBounds(DAY).start + 10 * 36e5;
    for (const r of (await getDayDetail(db, DAY, 1))!.records) {
      for (const method of ['credit_card', ...(r.tx!.amount === 3000 ? [] : ['cash', 'other'])] as const) {
        await expect(collectForRecord(db, r.id, { customerId: id, method: method as 'cash', at })).rejects.toThrow('uyuşmuyor');
      }
    }
    expect(await getBalance(db, id)).toBe(9000);
  });
  it('yöntemi yazan "açık hesap" ve "veresiye" satırı bir kez ve para olarak sayılır', async () => {
    const texts = ['Açık Hesap Kredi Kartı', 'Açık hesap nakit', 'Veresiye ödemesi nakit', 'Veresiye tahsilatı', 'Açık hesap', 'Veresiye kartı', 'Açık hesap kartı'];
    await importTransactions(db, { type: 'register', source: 'csv', rows: texts.map((t, i) => row(1000 + i, t)) });
    const { pos } = (await getDayDetail(db, DAY, 1))!;
    expect(pos).toMatchObject({ card: 1000, cash: 2003, other: 0, credit: 3015, total: 7021 });
    expect((await getDayDetail(db, DAY, 1))!.unknownMethod).toBe(1003);
  });
  it('önceki sürümde yüklenen veresiye tahsilatı satırı yeniden gelince mükerrer sayılır', async () => {
    const file = { type: 'register' as const, source: 'csv' as const, rows: [row(2000, 'Veresiye tahsilatı nakit')] };
    await importTransactions(db, { ...file, rows: [{ ...file.rows[0], group: 'other', rawMethod: 'Veresiye tahsilatı nakit' }] });
    await db.run("UPDATE pos_transactions SET method_group = 'other', fingerprint = ?", [`${DAY}|600||2000|other|1`]);
    expect(await importTransactions(db, file)).toMatchObject({ added: 0, duplicates: 1 });
  });
});

it('veresiye defterinden önceki gün sonu arşivi aynı tablolarla açılır', async () => {
  await createSale(db, { items: [{ productId: product, quantity: 1000, unitPrice: 700 }], payments: [{ method: 'cash', amount: 300 }, { method: 'credit_card', amount: 400 }] });
  await importTransactions(db, { type: 'register', source: 'csv', rows: [{ line: 1, day: DAY, minutes: 1, amount: 700, number: null, group: null, rawMethod: null }] });
  const live = await buildDayEnd(db, DAY);
  const { cash, ...old } = JSON.parse(JSON.stringify(live)) as DayEndData;
  expect(cash).toMatchObject({ expected: 300 });
  const titles = (data: DayEndData) => dayEndReport(data, { businessName: '', createdAt: 0 }).doc.tables.map((t) => t.title);
  expect(titles(old)).toEqual(titles(live).filter((t) => t !== 'Kasadaki nakit'));
  expect(posLines(old)).toEqual(posLines(live));
  // Şube dökümü olmayan daha eski arşiv
  const { posBranches: _b, posBranchIds: _i, branchId: _c, branchName: _n, ...older } = old;
  expect(posLines(older)).toEqual(posLines(live));
  expect(titles(older)).toEqual(titles(old));
});

it('kuruşlu kısmi iadeler karışık ödemede borcu ve parayı tam kapatır', async () => {
  const id = await saveCustomer(db, { name: 'Ayşe' });
  const sale = await createSale(db, { customerId: id, discount: 1, items: [{ productId: product, quantity: 7000, unitPrice: 143 }], payments: [{ method: 'cash', amount: 333 }, { method: 'credit', amount: 667 }] });
  const [item] = await getSaleItems(db, sale);
  for (let i = 0; i < 7; i++) await createReturn(db, { saleId: sale, refundMethod: 'cash', items: [{ saleItemId: item.id, quantity: 1000, restockable: true }] });
  expect(await db.get('SELECT SUM(total_amount) AS t, SUM(credit_amount) AS c FROM sale_returns')).toEqual({ t: 1000, c: 667 });
  expect(await getBalance(db, id)).toBe(0);
  expect((await buildDayEnd(db, DAY)).cash).toMatchObject({ expected: 0, refunds: 333 });
});
