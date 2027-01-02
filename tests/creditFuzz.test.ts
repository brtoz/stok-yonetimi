import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { getDayDetail, importTransactions } from '@/features/pos/service';
import { getPosDays } from '@/features/reports/queries';
import { addDays, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { saveBranch } from '@/services/branches';
import {
  addOpeningDebt, cancelEntry, collectPayment, correctBalance, getBalance, getBalances, getCustomer, getDebtAges, getOpenDebts, getReceivables, getStatement, listCustomers, listLedger, payBack, saveCustomer,
} from '@/services/customers';
import { buildDayEnd, posDifference } from '@/services/dayEnd';
import { PAYMENT_METHODS, type PaymentMethod, type SalePaymentMethod } from '@/services/domain';
import { lineTotal } from '@/lib/numbers';
import { getSalesSummary, tillGroups } from '@/services/reports';
import { cancelSale, createReturn, createSale, getReturnSplit, getSale, getSaleItems, refundShare, type PaymentInput } from '@/services/sales';
import { updateSettings, getSettings } from '@/services/settings';
import { verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

const DAY0 = '2026-03-02';
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

function random(seed: number) {
  let s = seed * 7919 + 17;
  const next = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  return { int, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)] };
}

interface Move { day: Day; branch: number; method: SalePaymentMethod; amount: number; sale: boolean }
interface Debt { customer: number; day: Day; amount: number }

/** Servislerden bağımsız defter: her işlemin etkisi elle toplanır. */
describe.each([1, 2, 3, 4, 5])('rastgele veresiye işlemleri %i', (seed) => {
  it('bakiye, borcun yaşı, kasa, ciro ve raporlar elle tutulan defterle aynıdır; geçmiş günler değişmez', async () => {
    const r = random(seed);
    const clock = new Date(2026, 2, 2, 9).getTime();
    vi.setSystemTime(clock);
    const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);
    const db: Db = await testDb();
    await updateSettings(db, { ...(await getSettings(db)), allowNegativeStock: true });
    const branches = [1, await saveBranch(db, { name: 'Çarşı', kind: 'branch' })];
    const products = [await addProduct(db, { name: 'A', initialStock: 500_000 }), await addProduct(db, { name: 'B', unit: 'kg', salePrice: 3333, initialStock: 90_000 })];
    const customers: number[] = [];
    for (const name of ['Ayşe', 'Ali', 'Can']) customers.push(await saveCustomer(db, { name }));
    const moves: Move[] = [];
    const debts: Debt[] = [];
    const sales: { id: number; customer: number | null; branch: number; payments: PaymentInput[]; returned: boolean; done: boolean }[] = [];
    const entries: { id: number; customer: number; branch: number; amount: number; method?: PaymentMethod; cancelled?: boolean }[] = [];
    const owed = (c: number) => debts.filter((d) => d.customer === c).reduce((n, d) => n + d.amount, 0);
    const closed = new Map<Day, string>();
    const some = (i: { unit: string }, left: number) => (i.unit === 'kg' ? r.int(1, left) : r.int(1, left / 1000) * 1000);
    const snapshot = async (day: Day) => JSON.stringify(await Promise.all([undefined, ...branches].map(async (b) => { const { posBranches: _p, ...d } = await buildDayEnd(db, day, b); return d; })));

    for (let step = 0; step < 120; step++) {
      tick(r.int(1, 90) * 60_000);
      if (r.chance(0.12)) {
        closed.set(toDay(), await snapshot(toDay()));
        tick(r.int(1, 20) * 864e5);
      }
      const today = toDay();
      const branch = r.pick(branches);
      const customer = r.pick(customers);
      const method = r.pick(PAYMENT_METHODS);
      const back = r.chance(0.15) ? Date.now() - r.int(1, 40) * 864e5 : undefined;
      const day = back === undefined ? today : toDay(back);
      if (back !== undefined) closed.delete(day);
      const op = r.int(1, 11);
      if (op <= 4) {
        const items = products.slice(0, r.int(1, 2)).map((productId, i) => ({ productId, quantity: i ? r.int(1, 2999) : r.int(1, 5) * 1000, unitPrice: r.int(1, 3333), discount: 0 }));
        for (const i of items) i.discount = r.chance(0.3) ? r.int(0, lineTotal(i.quantity, i.unitPrice)) : 0;
        const before = items.reduce((n, i) => n + lineTotal(i.quantity, i.unitPrice) - i.discount, 0);
        const discount = r.chance(0.4) ? r.int(0, before) : 0;
        let left = before - discount;
        const credit = r.chance(0.7) ? r.int(0, left) : 0;
        left -= credit;
        const payments: PaymentInput[] = credit ? [{ method: 'credit', amount: credit }] : [];
        while (left > 0) { const amount = r.chance(0.5) ? left : r.int(1, left); payments.push({ method: r.pick(PAYMENT_METHODS), amount }); left -= amount; }
        const buyer = credit || r.chance(0.3) ? customer : null;
        const id = await createSale(db, { branchId: branch, at: back, customerId: buyer, items, discount, payments });
        sales.push({ id, customer: buyer, branch, payments, returned: false, done: false });
        for (const p of payments) moves.push({ day, branch, method: p.method, amount: p.amount, sale: true });
        if (credit) debts.push({ customer, day, amount: credit });
      } else if (op === 5) {
        const sale = sales.find((s) => !s.done && !s.returned && r.chance(0.3));
        if (!sale) continue;
        const result = await cancelSale(db, sale.id);
        sale.done = true;
        for (const p of sale.payments) {
          moves.push({ day: today, branch: sale.branch, method: p.method, amount: -p.amount, sale: true });
          if (p.method === 'credit') { debts.push({ customer: sale.customer!, day: today, amount: -p.amount }); expect(result).toEqual({ customerId: sale.customer, balance: owed(sale.customer!) }); }
        }
      } else if (op <= 7) {
        const sale = sales.find((s) => !s.done && r.chance(0.3));
        if (!sale) continue;
        const items = (await getSaleItems(db, sale.id)).filter((i) => i.quantity > i.returned_quantity && r.chance(0.8))
          .map((i) => { const left = i.quantity - i.returned_quantity; return { saleItemId: i.id, quantity: r.chance(0.3) ? left : some(i, left), restockable: r.chance(0.7) }; });
        if (!items.length) continue;
        const earlier = (await getSale(db, sale.id))!.returned_amount;
        const total = (await getSaleItems(db, sale.id)).reduce((n, i) => n + refundShare(i.total_price, i.quantity, i.returned_quantity, items.find((x) => x.saleItemId === i.id)?.quantity ?? 0), 0);
        const split = await getReturnSplit(db, sale.id, total);
        expect(split.min <= split.suggested && split.suggested <= split.max && split.max <= total).toBe(true);
        const input = { saleId: sale.id, branchId: branch, refundMethod: method, items };
        for (const wrong of [split.min - 1, split.max + 1]) await expect(createReturn(db, { ...input, creditAmount: wrong })).rejects.toMatchObject({ code: 'credit_split' });
        const chosen = r.chance(0.5) ? r.int(split.min, split.max) : undefined;
        const id = await createReturn(db, { ...input, creditAmount: chosen });
        const row = (await db.get<{ total_amount: number; credit_amount: number }>('SELECT total_amount, credit_amount FROM sale_returns WHERE id = ?', [id]))!;
        expect(row.total_amount).toBe((await getSale(db, sale.id))!.returned_amount - earlier);
        expect(row.total_amount).toBe(total);
        expect(row.credit_amount).toBe(chosen ?? split.suggested);
        sale.returned = true;
        sale.done = (await getSale(db, sale.id))!.status === 'returned';
        moves.push({ day: today, branch, method, amount: row.credit_amount - row.total_amount, sale: true }, { day: today, branch, method: 'credit', amount: -row.credit_amount, sale: true });
        if (row.credit_amount) debts.push({ customer: sale.customer!, day: today, amount: -row.credit_amount });
      } else if (op === 8) {
        const amount = r.int(1, 9000);
        const over = amount > Math.max(0, owed(customer));
        const add = (allowCredit: boolean) => collectPayment(db, { customerId: customer, amount, method, branchId: branch, at: back, allowCredit });
        if (over) await expect(add(false)).rejects.toThrow(AppError);
        const { id, balance } = await add(over);
        entries.push({ id, customer, branch, amount: -amount, method });
        debts.push({ customer, day, amount: -amount });
        moves.push({ day, branch, method, amount, sale: false });
        expect(balance).toBe(owed(customer));
      } else if (op === 9) {
        const pick = r.int(1, 3);
        if (pick === 1) {
          if (owed(customer) >= 0) { await expect(payBack(db, { customerId: customer, amount: 1, method })).rejects.toThrow(AppError); continue; }
          const amount = r.int(1, -owed(customer));
          const { id } = await payBack(db, { customerId: customer, amount, method, branchId: branch, at: back });
          entries.push({ id, customer, branch, amount, method });
          debts.push({ customer, day, amount });
          moves.push({ day, branch, method, amount: -amount, sale: false });
        } else {
          const amount = pick === 2 ? r.int(1, 5000) : r.int(1, 2000) * (r.chance(0.5) ? 1 : -1);
          const when = pick === 2 ? day : today;
          const { id } = pick === 2 ? await addOpeningDebt(db, { customerId: customer, amount, day, branchId: branch }) : await correctBalance(db, { customerId: customer, amount, reason: 'Neden', allowCredit: true, branchId: branch });
          entries.push({ id, customer, branch, amount });
          debts.push({ customer, day: when, amount });
        }
      } else {
        const entry = entries.find((e) => !e.cancelled && r.chance(0.3));
        if (!entry) continue;
        entry.cancelled = true;
        await cancelEntry(db, entry.id);
        debts.push({ customer: entry.customer, day: today, amount: -entry.amount });
        if (entry.method) moves.push({ day: today, branch: entry.branch, method: entry.method, amount: entry.amount, sale: false });
      }

      if (step % 4) continue;
      // Bakiye, dökümü, yaşı
      const ages = await getDebtAges(db);
      for (const c of customers) {
        const balance = owed(c);
        expect(await getBalance(db, c)).toBe(balance);
        const open = await getOpenDebts(db, c);
        expect(open.reduce((n, d) => n + d.open, 0)).toBe(Math.max(0, balance));
        expect(open.every((d) => d.open > 0 && d.open <= d.amount)).toBe(true);
        expect((ages.get(c) ?? []).reduce((n, a) => n + a, 0)).toBe(Math.max(0, balance));
        const ledger = await listLedger(db, c, { limit: 1000 });
        expect(ledger[0]?.balance ?? 0).toBe(balance);
        let running = 0;
        for (const row of [...ledger].reverse()) expect(row.balance).toBe(running += row.amount);
        expect(new Set(ledger.map((l) => `${l.kind}${l.ref_id}`)).size).toBe(ledger.length);
      }
    }
    for (const [day, before] of closed) expect(await snapshot(day), day).toBe(before);

    // Dönem toplamları
    const range = { from: addDays(DAY0, -60), to: toDay() };
    const sum = (list: Move[], ok: (m: Move) => boolean) => list.filter(ok).reduce((n, m) => n + m.amount, 0);
    for (const b of [undefined, ...branches]) {
      const own = moves.filter((m) => b === undefined || m.branch === b);
      const s = await getSalesSummary(db, { ...range, branchId: b });
      for (const m of PAYMENT_METHODS) {
        expect(s.payments[m]).toBe(sum(own, (x) => x.sale && x.method === m));
        expect((s.collections?.received[m] ?? 0) - (s.collections?.paidBack[m] ?? 0)).toBe(sum(own, (x) => !x.sale && x.method === m));
      }
      expect(Object.values(s.payments).reduce((n, v) => n! + v!, 0)).toBe(s.netSales);
    }
    const days = [...new Set(moves.map((m) => m.day))];
    for (const day of days) {
      for (const b of branches) {
        const end = await buildDayEnd(db, day, b);
        const own = moves.filter((m) => m.day === day && m.branch === b);
        expect(end.cash!.expected).toBe(sum(own, (m) => m.method === 'cash'));
        // O günün kasa hareketinden üretilen rapor farksız çıkar.
        const list = await db.all<{ amount: number; payment_method: SalePaymentMethod }>('SELECT amount, payment_method FROM till_facts WHERE day = ? AND branch_id = ?', [day, b]);
        if (!list.length) continue;
        const group = (m: SalePaymentMethod) => (m === 'cash' ? 'cash' : m === 'transfer' || m === 'other' || m === 'credit' ? 'other' : 'card') as 'cash' | 'card' | 'other';
        const credits = list.some((l) => l.payment_method === 'credit') && r.chance(0.5);
        const rows = list.filter((l) => credits || l.payment_method !== 'credit').map((l, line) => ({ line, day, minutes: null, amount: l.amount, number: null, group: group(l.payment_method), rawMethod: l.payment_method === 'credit' ? 'Veresiye' : null }));
        if (!rows.length) continue;
        await importTransactions(db, { type: 'register', source: 'csv', branchId: b, rows });
        const detail = (await getDayDetail(db, day, b))!;
        const netCredit = list.filter((l) => l.payment_method === 'credit').reduce((n, l) => n + l.amount, 0);
        expect(detail.difference, `${day} ${b}`).toBe(0);
        expect(detail.creditLeftOut).toBe(detail.pos.credit ? 0 : netCredit);
        const after = await buildDayEnd(db, day, b);
        expect(after.posDifference).toBe(0);
        expect(posDifference(after.pos!, tillGroups(after.summary))).toBe(0);
      }
    }
    for (const row of await getPosDays(db, range)) if (row.pos !== null) expect(row.difference).toBe(0);

    // Müşteri toplamları
    const balances = customers.map(owed);
    const debt = balances.filter((b) => b > 0).reduce((n, b) => n + b, 0);
    expect(await getReceivables(db)).toMatchObject({ debt, credit: balances.filter((b) => b < 0).reduce((n, b) => n - b, 0) });
    for (const c of await listCustomers(db, { sort: 'oldest' })) {
      expect(c.balance).toBe(owed(c.id));
      expect((await getCustomer(db, c.id))!.oldest_debt_day).toBe(c.oldest_debt_day);
      const middle = addDays(range.from, 75);
      const [first, second] = [await getStatement(db, c.id, { from: range.from, to: middle }), await getStatement(db, c.id, { from: addDays(middle, 1), to: range.to })];
      expect(second!.opening).toBe(first!.closing);
      expect(second!.closing).toBe(c.balance);
    }

    // Kalan her şey iade edilince iadeler satışa kuruşu kuruşuna eşit olur.
    for (const sale of sales) {
      for (let guard = 0; ; guard++) {
        const row = (await getSale(db, sale.id))!;
        if (row.status === 'cancelled' || row.status === 'returned') break;
        const items = (await getSaleItems(db, sale.id)).filter((i) => i.quantity > i.returned_quantity);
        await createReturn(db, { saleId: sale.id, refundMethod: 'cash', items: items.map((i) => ({ saleItemId: i.id, restockable: true, quantity: guard > 2 ? i.quantity - i.returned_quantity : some(i, i.quantity - i.returned_quantity) })) });
      }
      const row = (await getSale(db, sale.id))!;
      if (row.status === 'returned') expect(row.returned_amount).toBe(row.total_amount);
      expect(await getReturnSplit(db, sale.id, 0)).toMatchObject({ min: 0, max: 0, suggested: 0 });
    }
    const all = await getSalesSummary(db, { from: range.from, to: toDay() });
    expect(all.netSales).toBe(0);
    // Borcun kalanı yalnızca devir ve düzeltmelerden gelir; satışların veresiyesi iade edilen paydan fazla silinemez.
    expect((await db.all('SELECT 1 FROM sales s JOIN sale_payments p ON p.sale_id = s.id AND p.payment_method = \'credit\' WHERE (SELECT SUM(credit_amount) FROM sale_returns r WHERE r.sale_id = s.id) > p.amount'))).toEqual([]);
    expect((await getBalances(db)).size).toBeLessThanOrEqual(3);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  }, 60_000);
});
