import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { SALE_DRAFT } from '@/features/drafts/types';
import { collectForRecord, getDayDetail, importTransactions } from '@/features/pos/service';
import { parseMethod } from '@/features/pos/parse';
import { loadReport } from '@/features/reports/load';
import type { ExpectedSale } from '@/features/transactions/moment';
import { initialPayment, readPayment, withCredit, type PaymentDraft } from '@/features/transactions/payment';
import { toCsv } from '@/lib/export/csv';
import { dayBounds, type Day } from '@/lib/dates';
import { addOpeningDebt, collectPayment, getBalance, getDebtAges, getOpenDebts, saveCustomer, setPromisedDay } from '@/services/customers';
import { createSale, listSales, summarizeSales } from '@/services/sales';

import { addProduct, testDb } from './helpers';

const DAY: Day = '2026-12-20';
const on = (day: Day, hour: number) => dayBounds(day).start + hour * 36e5;
let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: on(DAY, 15) });
  db = await testDb();
});
afterEach(() => { vi.useRealTimers(); });

const draft = (change: Partial<PaymentDraft> = {}, expected?: ExpectedSale): PaymentDraft => ({ ...initialPayment(expected, 10_000), ...change });

describe('ödeme adımı', () => {
  it('veresiyede şimdi alınan kısım ayrılır, kalanı deftere yazılır', () => {
    expect(readPayment(draft({ method: 'credit' }), 10_000)).toMatchObject({ payments: [{ method: 'credit', amount: 10_000 }], credit: 10_000, valid: true, change: 0 });
    expect(readPayment(draft({ method: 'credit', paidNow: '25,50', paidMethod: 'debit_card', reference: '77' }), 10_000)).toMatchObject({
      payments: [{ method: 'debit_card', amount: 2550, reference: '77' }, { method: 'credit', amount: 7450 }], credit: 7450, valid: true, cashDue: 0,
    });
    expect(readPayment(draft({ method: 'credit', paidNow: '100' }), 10_000)).toMatchObject({ payments: [{ method: 'cash', amount: 10_000 }], credit: 0, valid: true });
  });
  it('fazla ya da geçersiz alınan tutar kaydedilmez', () => {
    for (const paidNow of ['100,01', 'abc', '-5']) expect(readPayment(draft({ method: 'credit', paidNow }), 10_000)).toMatchObject({ valid: false, paidNowError: expect.any(String) });
    // Yöntem nakde çevrilince veresiye alanı satışı engellemez.
    expect(readPayment(draft({ method: 'cash', paidNow: 'abc' }), 10_000)).toMatchObject({ valid: true, credit: 0, payments: [{ method: 'cash', amount: 10_000 }] });
  });
  it('bölünmüş ödemede veresiye tek satırdır', () => {
    const rows = [{ key: 1, method: 'credit' as const, amount: '60', reference: '' }, { key: 2, method: 'cash' as const, amount: '40', reference: '' }];
    expect(readPayment(draft({ mode: 'split', rows, received: '50' }), 10_000)).toMatchObject({ valid: true, credit: 6000, cashDue: 4000, change: 1000 });
    expect(readPayment(draft({ mode: 'split', rows: rows.map((r) => ({ ...r, method: 'credit' as const })) }), 10_000).valid).toBe(false);
    const split = draft({ mode: 'split', rows });
    expect(withCredit(split)).toBe(split);
    expect(withCredit(draft({ mode: 'split' }))).toMatchObject({ mode: 'single', method: 'credit' });
  });
  it('mutabakattan gelen satırın payı hazır yazılır', () => {
    const row = { day: DAY, branchId: 1, amount: 4000, reference: '55', timeMissing: false };
    const credit = draft({}, { ...row, method: 'credit' });
    expect(readPayment(credit, 10_000, { ...row, method: 'credit' })).toMatchObject({ payments: [{ method: 'cash', amount: 6000 }, { method: 'credit', amount: 4000, reference: '55' }] });
    const card = withCredit(draft({}, { ...row, method: 'credit_card' }));
    expect(readPayment(card, 10_000, { ...row, method: 'credit_card' })).toMatchObject({ payments: [{ method: 'credit_card', amount: 4000, reference: '55' }, { method: 'credit', amount: 6000 }] });
  });
  it('taslakta alınan kısım saklanır, eski taslak da geçerlidir', () => {
    const line = { productId: 1, name: 'x', unit: 'adet', qty: '1', price: '1', discount: '', discountKind: 'amount' as const };
    const sale = (payment: unknown) => ({ branchId: 1, lines: [line], discount: '', discountKind: 'amount', moment: { day: '', time: '' }, payment, customerId: 3 });
    const { paidNow: _now, paidMethod: _method, ...old } = draft();
    expect([draft({ method: 'credit', paidNow: '5' }), old, { ...old, paidMethod: 'credit' }].map((p) => SALE_DRAFT.valid(sale(p)))).toEqual([true, true, false]);
  });
});

describe('alacak raporu', () => {
  it('borcun yaşı gün sınırlarında doğru dilime girer, ödeme en eskiden düşer', async () => {
    const id = await saveCustomer(db, { name: 'Ayşe Hanım' });
    const other = await saveCustomer(db, { name: 'Mehmet Usta' });
    await saveCustomer(db, { name: 'Borçsuz' });
    for (const [day, amount] of [['2026-12-20', 1], ['2026-11-20', 10], ['2026-11-19', 100], ['2026-10-21', 1000], ['2026-10-20', 10_000], ['2026-09-21', 100_000], ['2026-09-20', 1_000_000]] as const) {
      await addOpeningDebt(db, { customerId: id, amount, day });
    }
    expect((await getDebtAges(db)).get(id)).toEqual([11, 1100, 110_000, 1_000_000]);
    await collectPayment(db, { customerId: id, amount: 1_050_000, method: 'cash' });
    await collectPayment(db, { customerId: other, amount: 700, method: 'cash', allowCredit: true });
    await setPromisedDay(db, id, '2026-12-25');
    expect((await getDebtAges(db)).get(id)).toEqual([11, 1100, 60_000, 0]);
    expect((await getOpenDebts(db, id)).reduce((n, d) => n + d.open, 0)).toBe(await getBalance(db, id));
    const { doc } = await loadReport(db, 'receivables', { from: '2020-01-01', to: '2020-01-02', branchId: 1 }, 'revenue');
    expect(doc.tables.map((t) => [t.title, t.rows, t.total])).toEqual([
      ['Borçlu müşteriler', [['Ayşe Hanım', 61_111, 11, 1100, 60_000, 0, '2026-09-21', '2026-12-25']], ['Toplam', 61_111, 11, 1100, 60_000, 0, null, null]],
      ['Alacaklı müşteriler', [['Mehmet Usta', 700]], ['Toplam', 700]],
    ]);
    expect(doc.stats.slice(0, 2).map((s) => s.value)).toEqual([61_111, 1]);
    expect(toCsv(doc)).toContain('Borçlu müşteriler');
    expect(doc.fileName).toBe('veresiye-alacak-raporu-2026-12-20');
  });
});

it('satış listesi veresiyeye göre süzülür', async () => {
  const product = await addProduct(db, { initialStock: 10_000 });
  const customerId = await saveCustomer(db, { name: 'Ayşe Hanım' });
  const items = [{ productId: product, quantity: 1000, unitPrice: 3000 }];
  await createSale(db, { items, customerId, payments: [{ method: 'cash', amount: 3000 }] });
  const sale = await createSale(db, { items, customerId, payments: [{ method: 'cash', amount: 1000 }, { method: 'credit', amount: 2000 }] });
  expect((await listSales(db, { credit: true })).map((s) => s.id)).toEqual([sale]);
  expect(await summarizeSales(db, { credit: true, search: 'ayse' })).toEqual({ count: 1, total: 3000 });
});

describe('POS satırından tahsilat', () => {
  const row = { line: 1, day: DAY, minutes: null, amount: 2000, number: '0042', group: parseMethod('Kredi Kartı'), rawMethod: 'Kredi Kartı' };
  it('tahsilatı yazar ve satırla eşler; borçtan fazlası onaysız yazılmaz', async () => {
    const customerId = await saveCustomer(db, { name: 'Ayşe Hanım' });
    await addOpeningDebt(db, { customerId, amount: 1500, day: '2026-12-01' });
    await importTransactions(db, { type: 'pos', source: 'csv', rows: [row] });
    const id = (await getDayDetail(db, DAY, 1))!.records[0].id;
    const input = { customerId, method: 'credit_card' as const, at: on(DAY, 11) };
    await expect(collectForRecord(db, id, input)).rejects.toMatchObject({ code: 'over_debt' });
    await expect(collectForRecord(db, id, { ...input, at: on('2026-12-19', 11), allowCredit: true })).rejects.toThrow('gününe');
    expect(await getBalance(db, customerId)).toBe(1500);
    expect(await collectForRecord(db, id, { ...input, allowCredit: true })).toMatchObject({ balance: -500 });
    const d = (await getDayDetail(db, DAY, 1))!;
    expect(d).toMatchObject({ difference: 0, counts: { matched: 1, unresolved: 0 } });
    expect(d.records[0]).toMatchObject({ id, confirmed: true, unit: { kind: 'collection', customerName: 'Ayşe Hanım' } });
    expect(await db.all('SELECT payment_reference FROM customer_entries WHERE kind = ?', ['collection'])).toEqual([{ payment_reference: '0042' }]);
    await expect(collectForRecord(db, id, { ...input, allowCredit: true })).rejects.toThrow('beklemiyor');
  });
});
