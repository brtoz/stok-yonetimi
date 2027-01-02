import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/db/types';
import { getMovementTotals } from '@/features/reports/queries';
import { addDays, toDay } from '@/lib/dates';
import { getBusyTimes, getLosses, getStockHistory } from '@/services/analysis';
import { listBatches, updateBatch } from '@/services/batches';
import { listBranches, saveBranch, transferStock } from '@/services/branches';
import { getProduct } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchaseItems } from '@/services/purchases';
import { getCategorySales, getDashboard, getProductSales, getSalesSeries, getSalesSummary, getStockByUnit, getStockReport, type SalesSummary } from '@/services/reports';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, getBranchStock, listMovements, saveStockCount, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

let db: Db;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-04T09:00:00+03:00') });
  db = await testDb();
});
afterEach(() => { vi.useRealTimers(); });

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** Üç şubede rastgele işlemler: şubelerin toplamı işletmeyi vermeli, transfer kâr ve stok değerini değiştirmemeli. */
describe.each([1, 2, 3, 4, 5, 6])('şubeli rastgele işlemler %i', (seed) => {
  it.each([['average', false], ['average', true], ['fifo', false], ['fifo', true]] as const)('%s, eksi stok: %s', async (costMethod, allowNegativeStock) => {
    let state = seed * 104_729 + (allowNegativeStock ? 17 : 0);
    const rnd = (n: number) => { state = (state * 48_271) % 2_147_483_647; return state % n; };
    await updateSettings(db, { costMethod, allowNegativeStock, profitVat: seed % 2 ? 'included' : 'excluded' });
    const branches = [1, await saveBranch(db, { name: 'Çarşı', kind: 'branch' }), await saveBranch(db, { name: 'Depo', kind: 'warehouse' })];
    const ids = [await addProduct(db, { initialStock: 20_000 }), await addProduct(db, { name: 'Peynir', unit: 'kg', vatRate: 100, initialStock: 9_500 }), await addProduct(db, { name: 'Süt', trackExpiry: true })];
    const sales: number[] = [];
    const purchases: number[] = [];
    const done: Record<string, number> = {};
    for (let i = 0; i < 160; i++) {
      vi.setSystemTime(Date.now() + 3 * 3_600_000);
      const id = ids[rnd(3)];
      const kg = id === ids[1];
      const qty = kg ? 1 + rnd(5000) : (1 + rnd(5)) * 1000;
      const branchId = branches[rnd(3)];
      const date = [null, addDays(toDay(), rnd(40) - 5), addDays(toDay(), 7)][rnd(3)];
      const step = ['buy', 'buy', 'sell', 'sell', 'cancel', 'return', 'unbuy', 'move', 'move', 'count', 'edit', 'adjust'][rnd(12)];
      try {
        switch (step) {
          case 'buy': purchases.push(await createPurchase(db, {
            branchId, paymentMethod: 'cash', items: [{ productId: id, quantity: qty, unitPrice: 1500 + rnd(1500), expiryDate: date, batchNumber: `L${i}` }, { productId: id, quantity: 2000, unitPrice: 1000 + rnd(900), expiryDate: null }],
          })); break;
          case 'sell': {
            const items = [{ productId: id, quantity: qty, unitPrice: 2000 + rnd(3000) }, { productId: ids[rnd(3)], quantity: 1000, unitPrice: 3333 }];
            const gross = sum(items.map((x) => Math.round((x.quantity * x.unitPrice) / 1000)));
            const card = rnd(gross);
            sales.push(await createSale(db, { branchId, items, payments: [{ method: 'credit_card' as const, amount: card }, { method: 'cash' as const, amount: gross - card }].filter((p) => p.amount > 0) }));
            break;
          }
          case 'cancel': await cancelSale(db, sales[rnd(sales.length || 1)] ?? -1); break;
          case 'return': {
            const saleId = sales[rnd(sales.length || 1)] ?? -1;
            const item = (await getSaleItems(db, saleId))[rnd(2)];
            if (item) await createReturn(db, { saleId, branchId, items: [{ saleItemId: item.id, quantity: item.product_id === ids[1] ? item.quantity - item.returned_quantity : 1000, restockable: rnd(3) > 0 }], refundMethod: 'cash' });
            break;
          }
          case 'unbuy': {
            const target = purchases[rnd(purchases.length || 1)] ?? -1;
            const lines = await getPurchaseItems(db, target);
            const own = () => db.get<{ q: number }>(
              `SELECT COALESCE(SUM(b.remaining), 0) AS q FROM product_batches b JOIN product_batches o ON o.id = COALESCE(b.origin_id, b.id) JOIN stock_movements m ON m.id = o.movement_id
                JOIN purchases p ON p.id = m.reference_id AND p.branch_id = b.branch_id WHERE m.reference_type = 'purchase' AND m.reference_id = ?`, [target]);
            const before = (await own())?.q ?? 0;
            await cancelPurchase(db, target);
            expect((await own())!.q).toBe(Math.max(0, before - sum(lines.map((l) => l.quantity))));
            break;
          }
          case 'move': {
            const before = [(await getProduct(db, id))!.avg_cost_x100, (await getStockReport(db)).costValue, (await getSalesSummary(db, { from: '2026-01-01', to: '2027-01-01' })).grossProfit];
            await transferStock(db, { fromBranchId: branchId, toBranchId: branches[(branches.indexOf(branchId) + 1 + rnd(2)) % 3], items: [{ productId: id, quantity: qty }] });
            expect([(await getProduct(db, id))!.avg_cost_x100, (await getStockReport(db)).costValue, (await getSalesSummary(db, { from: '2026-01-01', to: '2027-01-01' })).grossProfit]).toEqual(before);
            break;
          }
          case 'count': await saveStockCount(db, { branchId, lines: [{ productId: id, systemQuantity: await getBranchStock(db, id, branchId), countedQuantity: qty }] }); break;
          case 'edit': {
            const list = await listBatches(db, id, branchId);
            if (list.length) { const b = list[rnd(list.length)]; await updateBatch(db, b.id, { expiryDate: date, batchNumber: 'X', quantity: kg ? 1 + rnd(b.remaining) : 1000 }); }
            break;
          }
          case 'adjust': {
            const list = await listBatches(db, id, branchId);
            if (rnd(2) && list.length) await adjustStock(db, { productId: id, branchId, type: 'waste', quantity: list[0].remaining, batchId: list[0].id });
            else await adjustStock(db, { productId: id, branchId, type: rnd(2) ? 'manual_in' : 'manual_out', quantity: qty, expiryDate: date });
          }
        }
        done[step] = (done[step] ?? 0) + 1;
      } catch (error) {
        if ((error as Error).name !== 'AppError') throw error;
      }
      expect(await verifyStockIntegrity(db)).toEqual([]);
    }
    for (const step of ['buy', 'sell', 'cancel', 'return', 'unbuy', 'move', 'count', 'edit', 'adjust']) expect(done[step]).toBeGreaterThan(0);
    expect(await db.all('PRAGMA foreign_key_check')).toEqual([]);

    // Hareketlerdeki ara stoklar zincirleme doğru
    const totals = new Map<string, number>();
    for (const m of (await listMovements(db, { limit: -1 })).reverse()) {
      for (const [key, after] of [[`${m.product_id}`, m.stock_after], [`${m.product_id}|${m.branch_id}`, m.branch_stock_after]] as const) {
        const next = (totals.get(key) ?? 0) + m.quantity;
        expect(after).toBe(next);
        totals.set(key, next);
      }
    }

    // Geçmiş stok, hareketler baştan yürütülerek bulunan gün sonu stoklarıyla aynı olmalı
    const period = { from: '2026-05-08', to: '2026-05-15' };
    const moves = await listMovements(db, { limit: -1 });
    for (const branchId of [undefined, ...branches]) {
      const history = await getStockHistory(db, { ...period, branchId });
      for (const id of ids) {
        const own = moves.filter((m) => m.product_id === id && (!branchId || m.branch_id === branchId));
        let stockDays = 0;
        for (let d = period.from; d <= period.to; d = addDays(d, 1)) stockDays += Math.max(0, sum(own.filter((m) => m.day <= d).map((m) => m.quantity)));
        expect(history.get(id)!.stockDays).toBe(stockDays);
      }
    }

    const range = { from: '2026-05-04', to: '2026-05-20' };
    const scopes = [range, ...branches.map((branchId) => ({ ...range, branchId }))];
    const compare = async <T>(load: (s: (typeof scopes)[number]) => Promise<T>, figures: (v: T) => Record<string, number>, slack = 0) => {
      const [all, ...each] = await Promise.all(scopes.map(load)).then((r) => r.map(figures));
      for (const key of new Set([...Object.keys(all), ...each.flatMap((e) => Object.keys(e))])) {
        expect([key, Math.abs((all[key] ?? 0) - sum(each.map((e) => e[key] ?? 0))) <= slack]).toEqual([key, true]);
      }
    };
    await compare((s) => getSalesSummary(db, s), (s: SalesSummary) => {
      const { margin, payments, groups, collections, ...rest } = s;
      void margin;
      expect(collections).toBeUndefined();
      return { ...rest, ...payments, ...groups };
    });
    await compare((s) => getProductSales(db, s), (rows) => Object.fromEntries(rows.flatMap((r) => [[`q${r.product_id}`, r.quantity], [`r${r.product_id}`, r.revenue], [`c${r.product_id}`, r.cost], [`p${r.product_id}`, r.profit]])));
    await compare((s) => getCategorySales(db, s), (rows) => Object.fromEntries(rows.map((r) => [String(r.category_id), r.revenue])));
    await compare((s) => getSalesSeries(db, s, 'week'), (rows) => Object.fromEntries(rows.flatMap((r) => [[r.key, r.revenue], [`${r.key}p`, r.profit]])));
    await compare((s) => getLosses(db, s), (v) => ({ surplus: v.surplus, ...Object.fromEntries(v.rows.map((r) => [`${r.kind}${r.id}`, r.cost])) }));
    await compare((s) => getBusyTimes(db, s), (v) => ({ n: v.count, t: v.total }));
    await compare((s) => getMovementTotals(db, s), (rows) => Object.fromEntries(rows.filter((r) => !r.type.startsWith('transfer')).flatMap((r) => [[r.type, r.count], [`${r.type}+`, r.incoming], [`${r.type}-`, r.outgoing]])));
    const negative = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM product_stock WHERE quantity < 0'))!.n > 0;
    if (!negative) {
      await compare((s) => getStockReport(db, 'branchId' in s ? s.branchId as number : undefined), (r) => ({ cost: r.costValue, sale: r.saleValue }), 3);
      await compare((s) => getStockHistory(db, s), (m) => Object.fromEntries([...m].map(([id, h]) => [String(id), h.stockDays])));
      expect(sum((await listBranches(db)).map((b) => b.cost_value)) - (await getStockReport(db)).costValue).toBeLessThanOrEqual(3);
    }
    // İşletme genelinde miktar, ürün satırlarının toplamıyla aynıdır (eksi şube diğerinden düşülür)
    const products = await Promise.all(ids.map((id) => getProduct(db, id)));
    const total = sum(products.map((p) => Math.max(0, p!.stock_quantity)));
    expect((await getDashboard(db)).stockQuantity).toBe(total);
    expect(sum((await getStockByUnit(db)).map((r) => r.quantity))).toBe(total);
  });
});
