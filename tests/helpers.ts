/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite';

import { createDb } from '@/db/createDb';
import { migrate } from '@/db/schema';
import type { Db, RawDriver } from '@/db/types';
import { createProduct, type ProductInput } from '@/services/products';

export async function testDb(): Promise<Db> {
  const sqlite = new DatabaseSync(':memory:');
  const raw: RawDriver = {
    exec: async (sql) => void sqlite.exec(sql),
    run: async (sql, params) => {
      const r = sqlite.prepare(sql).run(...params);
      return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) };
    },
    all: async <T>(sql: string, params: (string | number | null)[]) => sqlite.prepare(sql).all(...params).map((r) => ({ ...r })) as T[],
  };
  await migrate(raw);
  return createDb(raw);
}

export const addProduct = (db: Db, patch: Partial<ProductInput> = {}) =>
  createProduct(db, {
    name: 'Çikolata', barcodes: [], unit: 'adet', purchasePrice: 2000, salePrice: 3000, vatRate: 2000, minimumStock: 0, ...patch,
  });
