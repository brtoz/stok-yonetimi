import { expect, it } from 'vitest';

import { addPicked, addScanned, difference, lineError, refreshLines, toCountLines } from '@/features/stock/countModel';
import { getProduct } from '@/services/products';
import { saveStockCount } from '@/services/stock';

import { addProduct, testDb } from './helpers';

it('okutma adedi artırır, tartılan ürün elle girilir, değişen stok satırı yeniler', async () => {
  const db = await testDb();
  const a = (await getProduct(db, await addProduct(db, { initialStock: 10_000 })))!;
  const kg = (await getProduct(db, await addProduct(db, { name: 'Peynir', unit: 'kg', initialStock: 2500 })))!;
  let lines = addScanned(addScanned(addScanned([], a), kg), a);
  expect(lines.map((l) => [l.product.id, l.counted])).toEqual([[a.id, '2'], [kg.id, '']]);
  expect(lineError(lines[1])).not.toBeNull();
  expect(() => toCountLines(lines)).toThrow('Peynir');
  lines = addPicked(lines, kg);
  expect(lines[0].product.id).toBe(kg.id);
  lines = lines.map((l) => (l.product.id === kg.id ? { ...l, counted: '2,25' } : l));
  expect(difference(lines[0])).toBe(-250);

  const same = refreshLines(lines, new Map([[a.id, 10_000], [kg.id, 2500]]));
  expect(same).toEqual({ lines, changed: 0 });
  const stale = refreshLines(lines, new Map([[a.id, 9000], [kg.id, 2500]]));
  expect(stale.changed).toBe(1);
  expect(stale.lines[0]).toMatchObject({ system: 9000, counted: '' });

  await saveStockCount(db, { lines: toCountLines(lines) });
  expect((await getProduct(db, a.id))!.stock_quantity).toBe(2000);
  expect((await getProduct(db, kg.id))!.stock_quantity).toBe(2250);
});
