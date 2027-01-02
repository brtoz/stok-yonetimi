import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { getDayDetail, importTransactions, linkRecord, saveManualReport, syncBackdated } from '@/features/pos/service';
import { guessType, parseMethod, parseRows } from '@/features/pos/parse';
import { dayEndReport, posLines } from '@/features/reports/dayEnd';
import { REPORT_TYPES } from '@/features/reports/catalog';
import { loadReport } from '@/features/reports/load';
import { getPosDays } from '@/features/reports/queries';
import { listRecentOperations } from '@/features/transactions/queries';
import { addDays, dayBounds, toDay, type Day } from '@/lib/dates';
import { saveBranch, setBranchActive } from '@/services/branches';
import {
  addOpeningDebt, anonymizeCustomer, archiveCustomer, cancelEntry, collectPayment, correctBalance, creditAfter, findSimilarCustomers, getBalance, getBalances, getCustomer,
  getOpenDebts, getPromises, getReceivables, getStatement, listCustomers, listLedger, payBack, saveCustomer, setPromisedDay, unarchiveCustomer,
} from '@/services/customers';
import { buildDayEnd, closeDay, getCashTill, getClosing } from '@/services/dayEnd';
import { methodGroup, PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import { collectNotifications, planNotifications, saveNotificationSettings, timeOn } from '@/services/notifications';
import { createPurchase } from '@/services/purchases';
import { getCategorySales, getProductSales, getSalesSummary, tillGroups } from '@/services/reports';
import { cancelSale, createReturn, createSale, getReturnSplit, getSale, getSaleItems, listReturns, listSales, type PaymentInput } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
let product: number;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 12));
  db = await testDb();
  product = await addProduct(db, { unit: 'kg', initialStock: 100_000_000 });
});
afterEach(() => { vi.useRealTimers(); });
const goTo = (day: Day, hour = 12) => vi.setSystemTime(dayBounds(day).start + hour * 36e5);
const DAY = '2026-12-20';
const person = (name = 'Ayşe Hanım', more = {}) => saveCustomer(db, { name, ...more });
/** Birim fiyatı 1 kuruş × adet: tutar doğrudan verilir. */
const sell = (customerId: number | null, credit: number, paid: PaymentInput[] = [], more: { at?: number; branchId?: number } = {}) => {
  const payments = [...(credit ? [{ method: 'credit' as const, amount: credit }] : []), ...paid];
  const total = payments.reduce((n, p) => n + p.amount, 0);
  return createSale(db, { customerId, items: [{ productId: product, quantity: 1000, unitPrice: total }], payments, ...more });
};
const cash = (amount: number): PaymentInput => ({ method: 'cash', amount });
const card = (amount: number, reference?: string): PaymentInput => ({ method: 'credit_card', amount, reference });
const back = async (saleId: number, quantity: number, more: { refundMethod?: PaymentMethod; creditAmount?: number; branchId?: number } = {}) =>
  createReturn(db, { saleId, items: [{ saleItemId: (await getSaleItems(db, saleId))[0].id, quantity, restockable: true }], refundMethod: 'cash', ...more });
const code = (c: string) => ({ name: 'AppError', code: c });

describe('müşteri kaydı', () => {
  it('ad ve telefonla aranır; Türkçe harfler, başındaki 0 ve 90 fark etmez', async () => {
    const sukru = await person('Şükrü IŞIK', { phone: '0000 111 22 33' });
    await person('Çiğdem Öz', { phone: '' });
    const find = async (search: string) => (await listCustomers(db, { search })).map((c) => c.name);
    for (const text of ['sukru', 'ŞÜKRÜ', 'ışık', 'isik ŞÜK', '111 22', '0111-22-33', '(111) 22 33']) expect([text, await find(text)]).toEqual([text, ['Şükrü IŞIK']]);
    expect(await find('cigdem oz')).toEqual(['Çiğdem Öz']);
    expect(await find('%')).toEqual([]);
    expect(await findSimilarCustomers(db, { name: ' sükrü ışık ' })).toMatchObject([{ id: sukru }]);
    expect(await findSimilarCustomers(db, { name: 'Başka', phone: '+90 111 22 33' }, sukru)).toEqual([]);
    expect(await findSimilarCustomers(db, { name: 'Başka', phone: '111 22 33' })).toMatchObject([{ id: sukru }]);
    await expect(person('  ')).rejects.toThrow('boş bırakılamaz');
    await expect(person('A', { creditLimit: -1 })).rejects.toThrow('sınırı');
    await expect(person('A', { promisedDay: '2026-12-19' })).rejects.toThrow('bugün ya da sonrası');
  });
  it('sıralar ve süzer', async () => {
    const [a, b, c, d] = [await person('Ali', { creditLimit: 500 }), await person('Çetin'), await person('Can', { promisedDay: DAY }), await person('Zeki')];
    await addOpeningDebt(db, { customerId: a, amount: 1000, day: '2026-12-10' });
    await addOpeningDebt(db, { customerId: c, amount: 3000, day: '2026-12-01' });
    await collectPayment(db, { customerId: d, amount: 200, method: 'cash', allowCredit: true });
    const ids = async (q: Parameters<typeof listCustomers>[1]) => (await listCustomers(db, q)).map((x) => x.id);
    expect(await ids({})).toEqual([a, c, b, d]);
    expect(await ids({ sort: 'balance' })).toEqual([c, a, b, d]);
    expect(await ids({ sort: 'oldest' })).toEqual([c, a, b, d]);
    expect(await ids({ limit: 2, offset: 1 })).toEqual([c, b]);
    expect(await ids({ filter: 'debt' })).toEqual([a, c]);
    expect(await ids({ filter: 'credit' })).toEqual([d]);
    expect(await ids({ filter: 'limit' })).toEqual([a]);
    expect(await ids({ filter: 'promise' })).toEqual([]);
    expect(await getReceivables(db)).toEqual({ debt: 4000, debtors: 2, credit: 200, creditors: 1, overLimit: 1, promisePassed: 0 });
    goTo('2026-12-21');
    expect(await ids({ filter: 'promise' })).toEqual([c]);
    // Günü geçmiş söz dururken öteki bilgiler değiştirilebilir.
    await saveCustomer(db, { name: 'Can', promisedDay: DAY, note: 'x' }, c);
    await collectPayment(db, { customerId: c, amount: 3000, method: 'cash' });
    expect((await getCustomer(db, c))!.promised_day).toBeNull();
    expect(creditAfter((await getCustomer(db, a))!, 200)).toEqual({ balance: 1200, overLimit: 700 });
    expect(creditAfter((await getCustomer(db, b))!, 200)).toEqual({ balance: 200, overLimit: 0 });
  });
  it('yalnız sıfır bakiyeyle arşivlenir ve kişisel bilgileri silinir; geçmiş ve toplamlar kalır', async () => {
    const id = await person('Ayşe Hanım', { phone: '1', address: 'x', note: 'y', creditLimit: 1 });
    const sale = await sell(id, 1000);
    for (const act of [archiveCustomer, anonymizeCustomer]) await expect(act(db, id)).rejects.toMatchObject({ ...code('has_balance'), data: { balance: 1000 } });
    await collectPayment(db, { customerId: id, amount: 1000, method: 'cash', note: 'kızı getirdi' });
    const before = await getSalesSummary(db, { from: DAY, to: DAY });
    await archiveCustomer(db, id);
    await expect(sell(id, 100)).rejects.toMatchObject(code('archived'));
    await expect(collectPayment(db, { customerId: id, amount: 1, method: 'cash', allowCredit: true })).rejects.toMatchObject(code('archived'));
    expect(await listCustomers(db)).toEqual([]);
    expect(await listCustomers(db, { archived: true })).toHaveLength(1);
    expect((await getSale(db, sale))!.customer_name).toBe('Ayşe Hanım');
    await unarchiveCustomer(db, id);
    await anonymizeCustomer(db, id);
    expect(await getCustomer(db, id)).toMatchObject({ name: `Silinen müşteri #${id}`, phone: null, address: null, note: null, credit_limit: null, is_active: 0, credit_total: 1000, collected_total: 1000 });
    expect(JSON.stringify([await db.all('SELECT * FROM customers'), await db.all('SELECT * FROM customer_entries')])).not.toMatch(/Ayşe|ayse|kızı/);
    expect(await getSalesSummary(db, { from: DAY, to: DAY })).toEqual(before);
    await expect(unarchiveCustomer(db, id)).rejects.toThrow('arşivden çıkarılamaz');
    // Eski satış iptal edilirse alacağı gizli kalmaz.
    expect(await cancelSale(db, sale)).toEqual({ customerId: id, balance: -1000 });
    expect((await listCustomers(db, { filter: 'credit' })).map((c) => c.id)).toEqual([id]);
    await payBack(db, { customerId: id, amount: 1000, method: 'cash' });
    expect(await listCustomers(db)).toEqual([]);
  });
});

describe('veresiye satış', () => {
  it('müşteri ister, tek satır olur, kısmi olabilir; ciro, kâr ve stok peşin satışla aynıdır', async () => {
    const id = await person();
    await expect(sell(null, 100)).rejects.toMatchObject(code('customer_required'));
    await expect(sell(id, 100, [{ method: 'credit', amount: 5 }])).rejects.toThrow('tek satırda');
    await sell(id, 700, [cash(200), card(100)]);
    const s = await getSalesSummary(db, { from: DAY, to: DAY });
    expect(s).toMatchObject({ netSales: 1000, saleCount: 1, groups: { cash: 200, card: 100, other: 0 } });
    expect(s.payments).toMatchObject({ cash: 200, credit_card: 100, credit: 700 });
    expect(s.collections).toBeUndefined();
    const plain = await testDb();
    const same = await addProduct(plain, { unit: 'kg', initialStock: 100_000_000 });
    await createSale(plain, { items: [{ productId: same, quantity: 1000, unitPrice: 1000 }], payments: [cash(1000)] });
    const p = await getSalesSummary(plain, { from: DAY, to: DAY });
    expect([s.netSales, s.cost, s.grossProfit, s.quantity]).toEqual([p.netSales, p.cost, p.grossProfit, p.quantity]);
    await sell(id, 0, [cash(50)]);
    expect(await getCustomer(db, id)).toMatchObject({ balance: 700, sale_count: 2, sale_total: 1050, credit_total: 700 });
    expect((await listSales(db, { search: 'ayse' })).map((x) => x.credit_amount)).toEqual([0, 700]);
    expect(await listSales(db, { customerId: id })).toHaveLength(2);
  });
  it('veresiye alışta, tahsilatta ve para iadesinde kullanılamaz', async () => {
    const id = await person();
    const sale = await sell(id, 1000);
    const credit = 'credit' as PaymentMethod;
    expect(PAYMENT_METHODS).not.toContain('credit');
    await expect(createPurchase(db, { items: [{ productId: product, quantity: 1000, unitPrice: 1 }], paymentMethod: credit, paidAmount: 0 })).rejects.toThrow();
    await expect(collectPayment(db, { customerId: id, amount: 1, method: credit })).rejects.toThrow('Ödeme yöntemi');
    await expect(back(sale, 500, { refundMethod: credit })).rejects.toThrow('ödeme yöntemi');
  });
  it('iptal borcu siler, parayı geri verir; borç ödenmişse müşteri alacaklı kalır ve parası geri verilir', async () => {
    const id = await person();
    const sale = await sell(id, 700, [cash(300)]);
    await collectPayment(db, { customerId: id, amount: 500, method: 'cash' });
    goTo('2026-12-22');
    expect(await cancelSale(db, sale)).toEqual({ customerId: id, balance: -500 });
    expect(await getCashTill(db, { from: '2026-12-22', to: '2026-12-22' })).toEqual({ sales: 0, collected: 0, refunds: 300, paidBack: 0, expected: -300 });
    await expect(payBack(db, { customerId: id, amount: 501, method: 'cash' })).rejects.toMatchObject(code('over_credit'));
    expect(await payBack(db, { customerId: id, amount: 500, method: 'cash' })).toMatchObject({ balance: 0 });
    expect(await getOpenDebts(db, id)).toEqual([]);
    expect(await cancelSale(db, await sell(null, 0, [cash(5)]))).toEqual({ customerId: null, balance: 0 });
  });
});

describe('veresiye satışın iadesi', () => {
  it('önce borçtan düşülür, kalanı para olarak verilir; sınırlar borca göre değişir', async () => {
    const id = await person();
    const sale = await sell(id, 700, [cash(300)]);
    expect(await getReturnSplit(db, sale, 1000)).toEqual({ total: 1000, customerId: id, balance: 700, min: 700, max: 700, suggested: 700 });
    expect(await getReturnSplit(db, sale, 400)).toMatchObject({ min: 100, max: 400, suggested: 400 });
    for (const creditAmount of [99, 401, 1.5]) await expect(back(sale, 400, { creditAmount })).rejects.toMatchObject(code('credit_split'));
    await back(sale, 400, { creditAmount: 250 });
    expect(await getBalance(db, id)).toBe(450);
    expect((await listReturns(db, { saleId: sale }))[0]).toMatchObject({ return_total: 400, return_credit: 250 });
    await collectPayment(db, { customerId: id, amount: 400, method: 'cash' });
    // Veresiyenin 400'ü ödendi: 50 borç kaldı, gerisi para olarak verilebilir ya da alacak yazılabilir.
    expect(await getReturnSplit(db, sale, 600)).toMatchObject({ balance: 50, min: 50, max: 450, suggested: 50 });
    await back(sale, 600);
    expect(await getBalance(db, id)).toBe(0);
    const facts = await db.get<{ credit: number; money: number }>("SELECT SUM(CASE WHEN payment_method = 'credit' THEN amount END) AS credit, SUM(CASE WHEN payment_method <> 'credit' THEN amount END) AS money FROM payment_facts WHERE kind = 'return'");
    expect(facts).toEqual({ credit: -300, money: -700 });
  });
  it('veresiyesi olmayan satışta borçtan düşülmez', async () => {
    const id = await person();
    await addOpeningDebt(db, { customerId: id, amount: 500 });
    const sale = await sell(id, 0, [cash(300)]);
    expect(await getReturnSplit(db, sale, 300)).toMatchObject({ max: 0 });
    await expect(back(sale, 1000, { creditAmount: 1 })).rejects.toMatchObject(code('credit_split'));
    await back(sale, 1000);
    expect(await getBalance(db, id)).toBe(500);
  });
  it('kısmi iadeler kuruşu kuruşuna toplanır', async () => {
    const id = await person();
    const sale = await sell(id, 667, [cash(333)]);
    for (const q of [333, 333, 334]) await back(sale, q);
    expect(await getBalance(db, id)).toBe(0);
    expect(await getCashTill(db, { from: DAY, to: DAY })).toMatchObject({ sales: 333, refunds: 333 });
    expect((await getSale(db, sale))!.status).toBe('returned');
  });
});

describe('veresiye kayıtları', () => {
  it('borcu aşan tahsilat ve silme onay ister; iptal kendi gününe ters yazılır, kayıt değiştirilemez', async () => {
    const id = await person();
    await expect(collectPayment(db, { customerId: id, amount: 1, method: 'cash' })).rejects.toMatchObject(code('over_debt'));
    await addOpeningDebt(db, { customerId: id, amount: 1000, day: '2026-10-01' });
    await expect(collectPayment(db, { customerId: id, amount: 1001, method: 'cash' })).rejects.toMatchObject({ ...code('over_debt'), data: { balance: 1000 } });
    const taken = await collectPayment(db, { customerId: id, amount: 1200, method: 'cash', allowCredit: true });
    expect(taken.balance).toBe(-200);
    vi.advanceTimersByTime(1000);
    await expect(correctBalance(db, { customerId: id, amount: -10, reason: ' ' })).rejects.toThrow('neden');
    await expect(correctBalance(db, { customerId: id, amount: -10, reason: 'x' })).rejects.toMatchObject(code('over_debt'));
    await expect(correctBalance(db, { customerId: id, amount: 0, reason: 'x' })).rejects.toThrow('Tutar');
    expect(await correctBalance(db, { customerId: id, amount: 50, reason: 'Eksik yazılmış' })).toMatchObject({ balance: -150 });
    const closed = await closeDay(db, DAY);
    goTo('2026-12-21');
    expect(await cancelEntry(db, taken.id, 'Yanlış kişi')).toMatchObject({ balance: 1050 });
    await expect(cancelEntry(db, taken.id)).rejects.toThrow('zaten iptal');
    expect((await getClosing(db, closed))!.data.cash!.expected).toBe((await buildDayEnd(db, DAY)).cash!.expected);
    expect(await getCashTill(db, { from: '2026-12-21', to: '2026-12-21' })).toMatchObject({ collected: -1200, expected: -1200 });
    await expect(db.run('UPDATE customer_entries SET amount = 1 WHERE id = ?', [taken.id])).rejects.toThrow('değiştirilemez');
    await expect(db.run('DELETE FROM customer_entries')).rejects.toThrow('silinemez');
    expect((await listLedger(db, id)).map((r) => [r.kind, r.amount, r.balance, r.note, r.cancelled])).toEqual([
      ['collection_cancel', 1200, 1050, 'Yanlış kişi', 0], ['correction', 50, -150, 'Eksik yazılmış', 0], ['collection', -1200, -200, null, 1], ['opening', 1000, 1000, null, 0]]);
    await expect(addOpeningDebt(db, { customerId: id, amount: 1, day: '2026-12-22' })).rejects.toThrow('gelecekte');
    await expect(collectPayment(db, { customerId: id, amount: 1, method: 'cash', at: Date.now() + 1 })).rejects.toThrow('ileri');
  });
  it('hesap özeti açılış bakiyesiyle başlar', async () => {
    const id = await person();
    await addOpeningDebt(db, { customerId: id, amount: 1000, day: '2026-12-01' });
    await sell(id, 500);
    await collectPayment(db, { customerId: id, amount: 300, method: 'cash' });
    expect(await getStatement(db, id, { from: '2026-12-10', to: DAY })).toMatchObject({ opening: 1000, debit: 500, credit: 300, closing: 1200, rows: [{ kind: 'sale', balance: 1500, items: 'Çikolata', sale_total: 500 }, { kind: 'collection', balance: 1200 }] });
    expect(await getStatement(db, 99, { from: DAY, to: DAY })).toBeNull();
  });
  it('kapalı şubeye ve kapalı şubenin parasına dokunulmaz', async () => {
    const other = await saveBranch(db, { name: 'Çarşı', kind: 'branch' });
    const id = await person();
    await addOpeningDebt(db, { customerId: id, amount: 1000 });
    const entry = await collectPayment(db, { customerId: id, amount: 100, method: 'cash', branchId: other });
    await setBranchActive(db, other, false);
    await expect(collectPayment(db, { customerId: id, amount: 100, method: 'cash', branchId: other })).rejects.toMatchObject(code('closed_branch'));
    await expect(cancelEntry(db, entry.id)).rejects.toMatchObject(code('closed_branch'));
  });
  it('işlemler akışında tahsilat ve iptali müşterinin adıyla görünür', async () => {
    const id = await person();
    vi.advanceTimersByTime(1000);
    await addOpeningDebt(db, { customerId: id, amount: 1000, day: '2026-12-01' });
    vi.advanceTimersByTime(1000);
    const { id: entry } = await collectPayment(db, { customerId: id, amount: 400, method: 'cash' });
    vi.advanceTimersByTime(1000);
    await cancelEntry(db, entry);
    expect((await listRecentOperations(db, 3)).map((o) => [o.kind, o.ref_id, o.amount, o.detail])).toEqual([
      ['collection_cancel', id, -400, 'Ayşe Hanım'], ['collection', id, 400, 'Ayşe Hanım'], ['opening', id, 1000, '01.12.2026 günü için · Ayşe Hanım']]);
  });
});

describe('raporlar', () => {
  it('tahsilat satış, kâr, ürün ve KDV raporlarını değiştirmez; yalnız ayrı tabloda görünür', async () => {
    const id = await person();
    await sell(id, 5000, [cash(100)]);
    await sell(null, 0, [card(900)]);
    const range = { from: DAY, to: DAY };
    const read = async () => {
      const { collections: _c, ...summary } = await getSalesSummary(db, range);
      const docs = [];
      for (const type of REPORT_TYPES.filter((t) => t !== 'pos' && t !== 'receivables')) {
        const { doc, charts } = await loadReport(db, type, range, 'revenue');
        docs.push([type, doc.stats, doc.tables.filter((t) => t.title !== 'Veresiye tahsilatı').map((t) => t.rows), charts]);
      }
      return JSON.stringify([summary, docs, await getProductSales(db, range), await getCategorySales(db, range)]);
    };
    const before = await read();
    await collectPayment(db, { customerId: id, amount: 2000, method: 'cash' });
    await collectPayment(db, { customerId: id, amount: 1000, method: 'credit_card' });
    await addOpeningDebt(db, { customerId: id, amount: 777 });
    await correctBalance(db, { customerId: id, amount: -7, reason: 'Yuvarlama' });
    expect(await read()).toBe(before);
    const data = await buildDayEnd(db, DAY);
    expect(data.cash).toEqual({ sales: 100, collected: 2000, refunds: 0, paidBack: 0, expected: 2100 });
    expect(data.summary.collections).toMatchObject({ receivedTotal: 3000, paidBackTotal: 0, received: { cash: 2000, credit_card: 1000 } });
    const titles = (d: typeof data) => dayEndReport(d, { businessName: '', createdAt: 0 }).doc.tables.map((t) => t.title);
    expect(titles(data)).toEqual(['Ödeme yöntemleri', 'Veresiye tahsilatı', 'Kasadaki nakit', 'POS karşılaştırması', 'Kategorilere göre', 'Ürünlere göre']);
    // Veresiye defterinden önceki arşiv
    const { cash: _cash, ...old } = data;
    const { collections: _old, ...summary } = data.summary;
    expect(titles({ ...old, summary })).toEqual(['Ödeme yöntemleri', 'POS karşılaştırması', 'Kategorilere göre', 'Ürünlere göre']);
  });
});

describe('POS ve kasa raporu', () => {
  const row = (amount: number, minutes: number, rawMethod = 'Kredi Kartı', number: string | null = null) =>
    ({ line: 1, day: DAY, minutes, amount, number, group: parseMethod(rawMethod), rawMethod });
  const detail = async (day = DAY) => (await getDayDetail(db, day, 1))!;
  const agree = async () => {
    const d = await detail();
    expect((await buildDayEnd(db, DAY)).posDifference).toBe(d.difference);
    expect((await getPosDays(db, { from: DAY, to: DAY }))[0].difference).toBe(d.difference);
    return d;
  };
  it('kartla tahsilat POS satırıyla eşleşir; aynı gün iptali iki yönde de sayılmaz', async () => {
    const id = await person();
    await sell(id, 5000, [card(300)]);
    await collectPayment(db, { customerId: id, amount: 2000, method: 'credit_card', reference: '77' });
    await cancelEntry(db, (await collectPayment(db, { customerId: id, amount: 444, method: 'debit_card' })).id);
    await importTransactions(db, { type: 'pos', source: 'csv', rows: [row(300, 720), row(2000, 100, 'Kart', '0077')] });
    const d = await agree();
    expect([d.difference, d.counts]).toEqual([0, { matched: 2, amount_diff: 0, missing_in_app: 0, missing_in_pos: 0, manual_review: 0, unresolved: 0 }]);
    expect(d.records[0].unit).toMatchObject({ kind: 'collection', saleId: null, customerId: id, customerName: 'Ayşe Hanım', saleNumber: null });
  });
  it('sonradan girilen tahsilat bekleyen satırı çözer; elle de bağlanabilir', async () => {
    const id = await person();
    await addOpeningDebt(db, { customerId: id, amount: 9000, day: '2026-12-01' });
    await importTransactions(db, { type: 'pos', source: 'csv', rows: [row(2000, 600), row(1500, 660)] });
    expect((await detail()).counts.missing_in_app).toBe(2);
    goTo('2026-12-21');
    await collectPayment(db, { customerId: id, amount: 2000, method: 'credit_card', at: dayBounds(DAY).start + 10 * 36e5 });
    await syncBackdated(db);
    expect(await db.all('SELECT match_status, sale_id FROM reconciliation_records ORDER BY id')).toEqual(expect.arrayContaining([{ match_status: 'matched', sale_id: null }]));
    await collectPayment(db, { customerId: id, amount: 1400, method: 'credit_card', at: dayBounds(DAY).start + 9 * 36e5 });
    const d = await detail();
    const open = d.records.find((r) => r.tx?.amount === 1500)!;
    await linkRecord(db, open.id, d.units.find((u) => u.amount === 1400)!.key);
    expect((await detail()).records.find((r) => r.id === open.id)).toMatchObject({ status: 'amount_diff', difference: 100, confirmed: true });
  });
  it('kasa raporu veresiyeyi listelemiyorsa fark doğmaz ama söylenir', async () => {
    const id = await person();
    await sell(id, 5000, [cash(300)]);
    await collectPayment(db, { customerId: id, amount: 2000, method: 'cash' });
    await importTransactions(db, { type: 'register', source: 'csv', rows: [row(300, 720, 'Nakit'), row(2000, 720, 'Veresiye tahsilatı nakit')] });
    const d = await agree();
    expect(d).toMatchObject({ difference: 0, creditLeftOut: 5000, counts: { matched: 2, unresolved: 0 } });
    const note = dayEndReport(await buildDayEnd(db, DAY), { businessName: '', createdAt: 0 }).doc.tables.find((t) => t.title === 'POS karşılaştırması')!.note;
    expect(note).toContain('veresiye satış raporda ayrı listelenmediği için');
  });
  it('kasa raporu veresiyeyi listeliyorsa satır satır karşılaştırılır', async () => {
    const id = await person();
    await sell(id, 5000, [cash(300)]);
    await sell(id, 800);
    await importTransactions(db, { type: 'register', source: 'csv', rows: [row(300, 720, 'Nakit'), row(5000, 720, 'VERESİYE')] });
    const d = await agree();
    expect(d).toMatchObject({ difference: -800, creditLeftOut: 0, unknownMethod: 0, pos: { credit: 5000, other: 0, total: 5300 }, counts: { matched: 2, missing_in_pos: 1 } });
    expect(posLines(await buildDayEnd(db, DAY)).map((l) => [l.key, l.app, l.pos])).toEqual([['cash', 300, 300], ['card', 0, 0], ['other', 0, 0], ['credit', 5800, 5000], ['total', 6100, 5300]]);
    await saveManualReport(db, { day: DAY, type: 'register', total: 800, cash: 0, credit: 800 });
    expect((await agree()).difference).toBe(0);
  });
  it('raporda veresiye olup uygulamada yoksa fark görünür', async () => {
    await importTransactions(db, { type: 'register', source: 'csv', rows: [row(5000, 720, 'Açık Hesap')] });
    expect(await agree()).toMatchObject({ difference: 5000, counts: { missing_in_app: 1 } });
  });
  it('dosyadaki veresiye satırı kart raporuna girmez, kasa raporu sayılır', () => {
    const table = { name: 'x', rows: [['Tarih', 'Tutar', 'Ödeme Tipi'], ['20.12.2026', '50,00', 'Açık hesap'], ['20.12.2026', '20,00', 'Kredi Kartı']].map((cells, i) => ({ line: i + 1, cells })) } as unknown as Parameters<typeof guessType>[0];
    const layout = { header: 0, mapping: { date: 0, time: null, number: null, amount: 1, method: 2, kind: null, status: null } };
    expect(guessType(table, layout)).toBe('register');
    expect(parseRows(table, layout, { type: 'pos' }).rows.map((r) => r.amount)).toEqual([2000]);
  });
});

describe('ödeme sözü', () => {
  it('geçince bir kez bildirilir, ad ve tutar yazmaz; borç kapanınca biter', async () => {
    await updateSettings(db, { notificationsEnabled: true, notifyDayEnd: false, notifyBackup: false });
    const [a, b] = [await person('Ayşe Hanım', { promisedDay: '2026-12-22' }), await person('Mehmet Usta', { promisedDay: '2026-12-22' })];
    await person('Borçsuz', { promisedDay: '2026-12-21' });
    for (const id of [a, b]) await addOpeningDebt(db, { customerId: id, amount: 12_345 });
    expect(await getPromises(db)).toEqual([{ day: '2026-12-22', customers: 2 }]);
    const [plan, ...rest] = await planNotifications(db);
    expect(rest).toEqual([]);
    expect(plan).toMatchObject({ channel: 'credit', at: timeOn('2026-12-23', '09:00') });
    goTo('2026-12-22', 23);
    expect(await collectNotifications(db)).toEqual([]);
    goTo('2026-12-23');
    const [n, ...more] = await collectNotifications(db);
    expect(more).toEqual([]);
    expect(`${n.title} ${n.body} ${plan.title} ${plan.body}`).not.toMatch(/Ayşe|Mehmet|123/);
    await collectPayment(db, { customerId: a, amount: 12_345, method: 'cash' });
    expect(await collectNotifications(db)).toEqual([]);
    await setPromisedDay(db, b, '2026-12-25');
    await collectNotifications(db);
    expect(await db.get("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'promise' AND instr(dedupe_key, '~') = 0")).toEqual({ n: 0 });
    await saveNotificationSettings(db, { notifyPromise: false });
    goTo('2026-12-27');
    expect(await collectNotifications(db)).toEqual([]);
    expect(await planNotifications(db)).toEqual([]);
  });
});

/** Uygulama kodundan bağımsız defter: her kayıt düz bir listeye yazılır, bütün rakamlar ondan toplanır. */
interface Line { customer: number | null; day: Day; branch: number; debt: number; till: Partial<Record<PaymentMethod, number>>; revenue: number; origin: string; pay?: boolean; undoes?: boolean }
it.each([1, 2, 3, 4, 5, 6])('rastgele dizi %i: bakiye, defter, kasa, POS ve borç yaşı bağımsız hesapla aynıdır', async (start) => {
  let seed = start * 7919;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const amount = () => 1 + Math.floor(random() * 5000);
  const second = await saveBranch(db, { name: 'Çarşı', kind: 'branch' });
  const branches = [1, second];
  const stock = await addProduct(db, { name: 'İkinci', unit: 'kg', initialStock: 1000 });
  await updateSettings(db, { allowNegativeStock: true });
  const customers = [await person('A'), await person('B'), await person('C')];
  const lines: Line[] = [];
  interface ModelSale { id: number; customer: number; branch: number; total: number; credit: number; money: Partial<Record<PaymentMethod, number>>; returned: number; returnedCredit: number; quantity: number; gone: number; done: boolean; day: Day; at: number }
  const sales: ModelSale[] = [];
  const entries: { id: number; line: Line; done: boolean }[] = [];
  const firstAt = new Map<string, number>();
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const balanceOf = (c: number) => sum(lines.filter((l) => l.customer === c).map((l) => l.debt));
  const negate = (till: Line['till']) => Object.fromEntries(Object.entries(till).map(([m, v]) => [m, -v]));
  const add = (line: Line, at: number) => { lines.push(line); if (!firstAt.has(line.origin)) firstAt.set(line.origin, at); };

  for (let step = 0; step < 90; step++) {
    vi.advanceTimersByTime(Math.floor(random() * 6 * 36e5) + 1000);
    const now = Date.now();
    const today = toDay(now);
    const customer = pick(customers);
    const branch = pick(branches);
    const past = random() < 0.25 ? now - Math.floor(random() * 5 * 864e5) : undefined;
    const roll = random();
    if (roll < 0.35) {
      const money: Line['till'] = {};
      if (random() < 0.5) money[pick(PAYMENT_METHODS)] = amount();
      if (random() < 0.3) money[pick(PAYMENT_METHODS)] = amount();
      const credit = random() < 0.8 || !Object.keys(money).length ? amount() : 0;
      const total = credit + sum(Object.values(money));
      const quantity = pick([1000, 3000, 7000]);
      const at = past ?? now;
      // Miktar tutarı tam bölmesin: kuruş farkı iade paylarında ortaya çıkar.
      const unitPrice = Math.ceil((total * 1000) / quantity);
      const discount = Math.round((unitPrice * quantity) / 1000) - total;
      const id = await createSale(db, {
        customerId: customer, branchId: branch, at: past, items: [{ productId: pick([product, stock]), quantity, unitPrice }], discount,
        payments: [...Object.entries(money).map(([m, v]) => ({ method: m as PaymentMethod, amount: v })), ...(credit ? [{ method: 'credit' as const, amount: credit }] : [])],
      });
      sales.push({ id, customer, branch, total, credit, money, returned: 0, returnedCredit: 0, quantity, gone: 0, done: false, day: toDay(at), at });
      add({ customer, day: toDay(at), branch, debt: credit, till: money, revenue: total, origin: `s${id}` }, at);
    } else if (roll < 0.45) {
      const sale = pick(sales.filter((s) => !s.done && !s.gone).length ? sales.filter((s) => !s.done && !s.gone) : [undefined]);
      if (!sale) continue;
      const result = await cancelSale(db, sale.id);
      sale.done = true;
      add({ customer: sale.customer, day: today, branch: sale.branch, debt: -sale.credit, till: negate(sale.money), revenue: -sale.total, origin: `s${sale.id}`, undoes: today === sale.day }, now);
      expect(result.balance).toBe(sale.credit ? balanceOf(sale.customer) : 0);
    } else if (roll < 0.62) {
      const open = sales.filter((s) => !s.done && s.gone < s.quantity);
      if (!open.length) continue;
      const sale = pick(open);
      const quantity = random() < 0.4 ? sale.quantity - sale.gone : 1 + Math.floor(random() * (sale.quantity - sale.gone));
      const total = Math.round((sale.total * (sale.gone + quantity)) / sale.quantity) - Math.round((sale.total * sale.gone) / sale.quantity);
      const debt = Math.max(0, balanceOf(sale.customer));
      const max = Math.min(total, sale.credit - sale.returnedCredit);
      const moneyLeft = Math.max(0, sale.total - sale.credit - (sale.returned - sale.returnedCredit));
      const min = Math.min(max, debt, Math.max(0, total - moneyLeft));
      const chosen = random() < 0.5 ? undefined : min + Math.floor(random() * (max - min + 1));
      const credit = chosen ?? Math.min(max, debt);
      const method = pick(PAYMENT_METHODS);
      expect(credit).toBeGreaterThanOrEqual(min);
      await back(sale.id, quantity, { refundMethod: method, creditAmount: chosen, branchId: branch });
      sale.gone += quantity; sale.returned += total; sale.returnedCredit += credit;
      add({ customer: sale.customer, day: today, branch, debt: -credit, till: total > credit ? { [method]: credit - total } : {}, revenue: -total, origin: `s${sale.id}` }, now);
      if (sale.gone === sale.quantity) expect(sale.returned).toBe(sale.total);
    } else if (roll < 0.8) {
      const method = pick(PAYMENT_METHODS);
      const value = amount();
      const over = value > Math.max(0, balanceOf(customer));
      if (over) await expect(collectPayment(db, { customerId: customer, amount: value, method })).rejects.toMatchObject(code('over_debt'));
      const { id, balance } = await collectPayment(db, { customerId: customer, amount: value, method, branchId: branch, at: past, allowCredit: over });
      const line: Line = { customer, day: toDay(past ?? now), branch, debt: -value, till: { [method]: value }, revenue: 0, origin: `e${id}`, pay: true };
      add(line, past ?? now); entries.push({ id, line, done: false });
      expect(balance).toBe(balanceOf(customer));
    } else if (roll < 0.86) {
      const credit = -balanceOf(customer);
      if (credit <= 0) continue;
      const method = pick(PAYMENT_METHODS);
      const value = 1 + Math.floor(random() * credit);
      const { id } = await payBack(db, { customerId: customer, amount: value, method, branchId: branch });
      const line: Line = { customer, day: today, branch, debt: value, till: { [method]: -value }, revenue: 0, origin: `e${id}`, pay: true };
      add(line, now); entries.push({ id, line, done: false });
    } else if (roll < 0.91) {
      const value = amount() * (random() < 0.5 ? 1 : -1);
      const { id } = value > 0 && random() < 0.5
        ? await addOpeningDebt(db, { customerId: customer, amount: value, branchId: branch })
        : await correctBalance(db, { customerId: customer, amount: value, reason: 'Düzeltme', branchId: branch, allowCredit: true });
      const line: Line = { customer, day: today, branch, debt: value, till: {}, revenue: 0, origin: `e${id}`, pay: value < 0 };
      add(line, now); entries.push({ id, line, done: false });
    } else if (roll < 0.97) {
      const open = entries.filter((e) => !e.done);
      if (!open.length) continue;
      const entry = pick(open);
      entry.done = true;
      await cancelEntry(db, entry.id);
      add({ ...entry.line, day: today, debt: -entry.line.debt, till: negate(entry.line.till), undoes: today === entry.line.day }, now);
    } else if (balanceOf(customer) === 0) {
      await archiveCustomer(db, customer);
      await unarchiveCustomer(db, customer);
    } else await expect(archiveCustomer(db, customer)).rejects.toMatchObject(code('has_balance'));

    expect(await getBalances(db)).toEqual(new Map(customers.filter((c) => lines.some((l) => l.customer === c && l.debt !== 0)).map((c) => [c, balanceOf(c)])));
  }

  for (const c of customers) {
    const ledger = await listLedger(db, c, { limit: 1000 });
    expect(ledger.length).toBe(lines.filter((l) => l.customer === c && l.debt !== 0).length);
    expect(ledger[0]?.balance ?? 0).toBe(balanceOf(c));
    ledger.forEach((r, i) => expect(r.balance - r.amount).toBe(ledger[i + 1]?.balance ?? 0));
    expect([...await listLedger(db, c, { limit: 7 }), ...await listLedger(db, c, { limit: 1000, offset: 7 })]).toEqual(ledger);
    const from = addDays(DAY, 6);
    const s = (await getStatement(db, c, { from, to: '2027-12-31' }))!;
    expect(s.opening).toBe(sum(lines.filter((l) => l.customer === c && l.day < from).map((l) => l.debt)));
    expect(s.closing).toBe(balanceOf(c));
    expect(s.rows.at(-1)?.balance ?? s.opening).toBe(s.closing);

    // Borç yaşı: ödenen para en eski borçtan düşer.
    const origins = new Map<string, { debt: number; pay: boolean; kind: string }>();
    for (const l of lines.filter((x) => x.customer === c)) {
      const o = origins.get(l.origin) ?? { debt: 0, pay: !!l.pay, kind: l.origin[0] };
      o.debt += l.debt;
      origins.set(l.origin, o);
    }
    let paid = -sum([...origins.values()].filter((o) => o.pay).map((o) => o.debt));
    const debts = [...origins].filter(([, o]) => !o.pay && o.debt > 0).sort(([a], [b]) => firstAt.get(a)! - firstAt.get(b)!);
    const open: [string, number][] = [];
    for (const [key, o] of debts) {
      const used = Math.min(Math.max(0, paid), o.debt);
      paid -= used;
      if (o.debt > used) open.push([key, o.debt - used]);
    }
    const found = await getOpenDebts(db, c);
    expect(sum(found.map((d) => d.open))).toBe(Math.max(0, balanceOf(c)));
    if (paid >= 0) expect(found.map((d) => [`${d.source[0]}${d.origin_id}`, d.open])).toEqual(open);
  }

  const days = [...new Set(lines.map((l) => l.day))].sort();
  for (const day of days) for (const branchId of [undefined, ...branches]) {
    const own = lines.filter((l) => l.day === day && (!branchId || l.branch === branchId));
    const inTill = (list: Line[], m: PaymentMethod) => sum(list.map((l) => l.till[m] ?? 0));
    const s = await getSalesSummary(db, { from: day, to: day, branchId });
    expect(s.netSales).toBe(sum(own.map((l) => l.revenue)));
    expect(sum(Object.values(s.payments))).toBe(s.netSales);
    const till = tillGroups(s);
    for (const g of ['cash', 'card', 'other'] as const) expect([day, g, till[g]]).toEqual([day, g, sum(PAYMENT_METHODS.filter((m) => methodGroup(m) === g).map((m) => inTill(own, m)))]);
    expect((await getCashTill(db, { from: day, to: day, branchId })).expected).toBe(inTill(own, 'cash'));
    if (!branchId) continue;

    // O günün POS slipleri: aynı gün geri alınan kayıt dışında bütün kart hareketleri
    const undone = new Set(own.filter((l) => l.undoes).map((l) => l.origin));
    const slips = own.filter((l) => !(undone.has(l.origin) && (l.undoes || l.origin[0] === 'e' || l.revenue > 0))).map((l) => (l.till.credit_card ?? 0) + (l.till.debit_card ?? 0)).filter(Boolean);
    if (!slips.length) continue;
    await importTransactions(db, { type: 'pos', source: 'csv', branchId, keepDuplicates: true, rows: slips.map((a, i) => ({ line: i, day, minutes: null, amount: a, number: null, group: 'card' as const, rawMethod: 'Kart' })) });
    const d = (await getDayDetail(db, day, branchId))!;
    expect([day, branchId, d.difference, d.counts.missing_in_app, d.counts.missing_in_pos]).toEqual([day, branchId, 0, 0, 0]);
    expect((await buildDayEnd(db, day, branchId)).posDifference).toBe(0);
  }
  expect((await getReceivables(db)).debt - (await getReceivables(db)).credit).toBe(sum(customers.map(balanceOf)));
  expect(await verifyStockIntegrity(db)).toEqual([]);
  expect(await db.all('PRAGMA foreign_key_check')).toEqual([]);
});
