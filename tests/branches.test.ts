import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { getBranchBlockers, listTransferable } from '@/features/branches/queries';
import { addToTransfer, readTransferLine } from '@/features/branches/transferModel';
import { addScanned, moveLines, refreshLines, toCountLines } from '@/features/stock/countModel';
import { getStockCount, getStockLevels, hasSource, movementSource } from '@/features/stock/queries';
import { listRecentOperations } from '@/features/transactions/queries';
import { listTransfers, saveBranch, setActiveBranch, transferStock } from '@/services/branches';
import { findByBarcode, getProduct, listProducts, setProductActive } from '@/services/products';
import { createReturn, createSale, getSaleItems, listReturns } from '@/services/sales';
import { listMovements, listStockCounts, saveStockCount, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';

describe('şube ekranları', () => {
  let db: Db; let depot: number; let id: number;
  beforeEach(async () => {
    db = await testDb();
    id = await addProduct(db, { barcodes: ['8690000000012'], initialStock: 10_000 });
    depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
  });
  const move = (quantity: number) => transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: id, quantity }] });

  it('ürün, verilen şubenin stokuyla okunur ve şube stokuna göre sıralanır', async () => {
    const other = await addProduct(db, { name: 'Bal', initialStock: 6000 });
    await move(8000);
    expect((await getProduct(db, id, depot))!.branch_stock).toBe(8000);
    expect((await findByBarcode(db, '8690000000012', depot))!.branch_stock).toBe(8000);
    expect((await getProduct(db, id))!.branch_stock).toBe(2000);
    const order = async (branchId?: number) => (await listProducts(db, { sort: 'stock', descending: true, branchId })).map((p) => p.id);
    expect(await order()).toEqual([id, other]);
    expect(await order(1)).toEqual([other, id]);
  });

  it('sayım şube stokuyla yapılır; şube değişince raftaki sayım korunur', async () => {
    await move(3000);
    let lines = addScanned([], (await getProduct(db, id, 1))!);
    expect(lines[0]).toMatchObject({ system: 7000, counted: '1' });
    const levels = await getStockLevels(db, [id], depot);
    lines = moveLines(lines, levels);
    expect(lines[0]).toMatchObject({ system: 3000, counted: '1' });
    expect(refreshLines(lines, levels).changed).toBe(0);
    // Etkin şube 1 iken bile sayım depoya yazılır
    const count = await saveStockCount(db, { branchId: depot, lines: toCountLines(lines) });
    expect(await getProduct(db, id, depot)).toMatchObject({ branch_stock: 1000, stock_quantity: 8000 });
    expect((await getStockCount(db, count))!.branch_name).toBe('Depo');
    expect(await listStockCounts(db, 1)).toEqual([]);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });

  it('transfer satırı çıkış stokunu aşmaz', () => {
    const product = { id: 1, name: 'Su', unit: 'adet' };
    const once = addToTransfer([], product, 2000);
    const full = addToTransfer(addToTransfer(once.lines, product, 2000).lines, product, 2000);
    expect(full.refused).toContain('yalnızca 2');
    expect(full.lines).toEqual([{ productId: 1, name: 'Su', unit: 'adet', qty: '2' }]);
    expect(addToTransfer([], product, 0)).toMatchObject({ lines: [], refused: expect.stringContaining('stok yok') });
    expect(addToTransfer([], { ...product, unit: 'kg' }, 250).lines[0].qty).toBe('0,25');
    expect(readTransferLine({ ...once.lines[0], qty: '3' }, 2000).error).toContain('En fazla');
    expect(readTransferLine({ ...once.lines[0], qty: '1,5' }, 2000).error).toContain('tam sayı');
    expect(readTransferLine(once.lines[0], 2000)).toEqual({ quantity: 1000, error: null });
  });

  it('kapatmayı engelleyen ve taşınabilen stok, pasif ürünleri de kapsar', async () => {
    await move(4000);
    await setProductActive(db, id, false);
    expect(await getBranchBlockers(db, depot)).toEqual({ positive: 1, negative: 0 });
    expect(await listTransferable(db, depot)).toMatchObject([{ id, stock: 4000 }]);
  });

  it('transfer hareketten açılır, son işlemlerde ve şube süzgecinde görünür', async () => {
    const third = await saveBranch(db, { name: 'Çarşı', kind: 'branch' });
    const transfer = await move(1000);
    const [movement] = await listMovements(db, { branchId: depot });
    expect(hasSource(movement)).toBe(true);
    expect(await movementSource(db, movement)).toEqual({ pathname: '/transfer/[id]', params: { id: String(transfer) } });
    expect((await listRecentOperations(db, 5)).find((o) => o.kind === 'transfer')).toMatchObject({ ref_id: transfer, amount: 1, branch: 'Merkez → Depo' });
    expect((await listTransfers(db, 10, 0, depot)).map((t) => t.id)).toEqual([transfer]);
    expect(await listTransfers(db, 10, 0, third)).toEqual([]);
  });

  it('iade başka şubede alınırsa listede o şube yazar', async () => {
    const sale = await createSale(db, { branchId: 1, items: [{ productId: id, quantity: 2000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 6000 }] });
    await setActiveBranch(db, depot);
    await createReturn(db, { saleId: sale, branchId: depot, refundMethod: 'cash', items: [{ saleItemId: (await getSaleItems(db, sale))[0].id, quantity: 1000, restockable: true }] });
    expect(await listReturns(db, { saleId: sale })).toMatchObject([{ branch_id: depot, branch_name: 'Depo' }]);
    expect((await getProduct(db, id, depot))!.branch_stock).toBe(1000);
  });
});
