/* Tohumlu rastgele satış, iptal, iade ve POS satırları; kullanıcı kararları da rastgele verilir. */
import { afterEach, expect, it, vi } from 'vitest';
import { getDayDetail, importTransactions, syncDay, explainRecord, linkRecord, undoRecord } from '@/features/pos/service';
import type { PosRow } from '@/features/pos/parse';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { buildDayEnd } from '@/services/dayEnd';
import { verifyStockIntegrity, adjustStock, saveStockCount } from '@/services/stock';
import { getSalesSummary } from '@/services/reports';
import { getProduct } from '@/services/products';
import { loadReport } from '@/features/reports/load';
import { REPORT_TYPES } from '@/features/reports/catalog';
import { addProduct, testDb } from './helpers';

afterEach(() => vi.useRealTimers());

const M = ['cash', 'credit_card', 'debit_card', 'transfer', 'other'] as const;
it.each(Array.from({ length: 20 }, (_, i) => i + 1))('tohum %i: her POS satırı tek kayıtta, her ödeme en çok bir kez; raporlar toplamlarla tutar', async (seed) => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T09:00:00+03:00') });
  let st = seed * 104729; const rnd = (n: number) => { st = (st * 48271) % 2147483647; return st % n; };
  const db = await testDb(); await updateSettings(db, { allowNegativeStock: true, costMethod: seed % 2 ? 'fifo' : 'average' });
  const p = await addProduct(db, { unit: 'kg', initialStock: 3000 });
  const rows: PosRow[] = []; const sales: number[] = [];
  const g = (m: string) => (m === 'cash' ? 'cash' : m.includes('card') ? 'card' : 'other') as PosRow['group'];
  const amounts = [1000, 1000, 1500, 2000, 700];
  for (let i = 0; i < 25; i++) {
    vi.setSystemTime(Date.now() + rnd(20) * 60000);
    const now = new Date(); const minutes = now.getHours() * 60 + now.getMinutes();
    const add = (amount: number, m: string, ref?: string) => { if (rnd(10) > 0) rows.push({ line: i, day: '2026-12-30', minutes: rnd(8) ? minutes + rnd(4) : null, number: rnd(2) ? ref ?? null : null, amount: rnd(12) ? amount : amount + 50, group: rnd(9) ? g(m) : null, rawMethod: null }); };
    const k = rnd(7);
    if (k < 5) {
      const pays = Array.from({ length: 1 + (rnd(4) === 0 ? 1 : 0) }, () => ({ method: M[rnd(5)], amount: amounts[rnd(5)], reference: String(rnd(50) + 100) }));
      const total = pays.reduce((t, x) => t + x.amount, 0);
      sales.push(await createSale(db, { items: [{ productId: p, quantity: 1000, unitPrice: total }], payments: pays }));
      pays.forEach((x) => add(x.amount, x.method, x.reference));
    } else if (sales.length) {
      const id = sales[rnd(sales.length)];
      try {
        if (k === 5) await cancelSale(db, id);
        else { const [it] = await getSaleItems(db, id); const m = M[rnd(5)]; await createReturn(db, { saleId: id, items: [{ saleItemId: it.id, quantity: 333, restockable: !!rnd(2) }], refundMethod: m }); add(-Math.round(it.total_price * 0.333), m); }
      } catch (e) { expect((e as Error).name).toBe('AppError'); }
    }
    if (rnd(6) === 0) await adjustStock(db, { productId: p, type: 'waste', quantity: 1234 });
    expect(await verifyStockIntegrity(db)).toEqual([]);
  }
  const type = seed % 3 ? 'register' : 'pos';
  const use = type === 'pos' ? rows.filter((r) => !r.group || r.group === 'card') : rows;
  if (!use.length) return;
  await importTransactions(db, { rows: use, type, source: 'csv' });
  const check = async () => {
    const d = (await getDayDetail(db, '2026-12-30', 1))!;
    expect(d.records.filter((r) => r.tx).map((r) => r.tx!.id).sort((a, b) => a - b)).toEqual([...new Set(d.records.filter((r) => r.tx).map((r) => r.tx!.id))].sort((a, b) => a - b));
    expect(d.records.filter((r) => r.tx).length).toBe(use.length);
    const atoms = d.records.flatMap((r) => r.unit?.atoms ?? []);
    expect(new Set(atoms).size).toBe(atoms.length);
    expect(d.difference).toBe((await buildDayEnd(db, '2026-12-30')).posDifference);
    // Aday bekleyen yoksa kayıt farklarının toplamı genel farka eşit olmalı
    if (!d.counts.manual_review && !d.records.some((r) => r.confirmed)) {
      expect(d.records.reduce((t, r) => t + r.difference, 0)).toBe(d.difference);
    }
    expect(await syncDay(db, '2026-12-30', 1)).toBe(false);
    return d;
  };
  for (let i = 0; i < 20; i++) {
    const d = await check(); if (!d.records.length) break;
    const r = d.records[rnd(d.records.length)];
    try {
      const k = rnd(3);
      if (k === 0) await explainRecord(db, r.id, 'other');
      else if (k === 1 && r.tx) await linkRecord(db, r.id, (r.candidates[0] ?? d.units[rnd(d.units.length)]).key);
      else if (r.confirmed) await undoRecord(db, r.id);
    } catch (e) { expect((e as Error).name + (e as Error).message).toMatch(/AppError/); }
  }
  await check();
  const s = await getSalesSummary(db, { from: '2026-12-30', to: '2026-12-30' });
  expect(Object.values(s.payments).reduce((a, b) => a + b, 0)).toBe(s.netSales);
  const q = (await getProduct(db, p))!;
  await saveStockCount(db, { lines: [{ productId: p, systemQuantity: q.stock_quantity, countedQuantity: 0 }] });
  expect(await verifyStockIntegrity(db)).toEqual([]);
  for (const t of REPORT_TYPES) {
    const { doc } = await loadReport(db, t, { from: '2026-12-01', to: '2026-12-31' }, 'revenue');
    for (const tb of doc.tables) if (tb.total) tb.columns.forEach((c, i) => {
      if (c.type !== 'money' || tb.total![i] === null) return;
      const sum = tb.rows.reduce((n, r) => n + ((r[i] as number) ?? 0), 0);
      // Stok değerleri satırda kuruşa yuvarlanır
      if (t !== 'stock') expect([t, tb.title, c.label, sum]).toEqual([t, tb.title, c.label, tb.total![i]]);
    });
  }
});
