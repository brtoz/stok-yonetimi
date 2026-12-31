import { DatabaseSync } from 'node:sqlite';

import { expect, it } from 'vitest';

import { createDb } from '@/db/createDb';
import { migrate } from '@/db/schema';
import type { Db, RawDriver } from '@/db/types';
import { getDayDetail, importTransactions, linkRecord, saveDayNote, saveManualReport } from '@/features/pos/service';
import { REPORT_TYPES } from '@/features/reports/catalog';
import { loadReport } from '@/features/reports/load';
import { validateBackup } from '@/lib/backupCheck';
import { addDays, toDay } from '@/lib/dates';
import { saveCategory } from '@/services/categories';
import { closeDay, listClosings } from '@/services/dayEnd';
import { createProduct, getProduct, updateProduct, type ProductInput } from '@/services/products';
import { cancelPurchase, createPurchase, getPurchaseItems } from '@/services/purchases';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, saveStockCount, verifyStockIntegrity } from '@/services/stock';
import { saveSupplier } from '@/services/suppliers';

type Row = Record<string, string | number | null>;
const open = () => {
  const sqlite = new DatabaseSync(':memory:');
  const raw: RawDriver = {
    exec: async (sql) => void sqlite.exec(sql),
    run: async (sql, p) => { const r = sqlite.prepare(sql).run(...p); return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    all: async <T>(sql: string, p: (string | number | null)[]) => sqlite.prepare(sql).all(...p).map((r) => ({ ...r })) as T[],
  };
  return { sqlite, raw, db: createDb(raw) };
};
const product: ProductInput = { name: 'Çikolata', barcodes: ['8690000000001', '8690000000002'], unit: 'adet', purchasePrice: 2000, salePrice: 3000, vatRate: 2000, minimumStock: 5000, initialStock: 20_000 };
const today = toDay();

/** Dolu bir işletme: her tablo en az bir satır alır. */
async function fill(db: Db) {
  await updateSettings(db, { costMethod: 'fifo', allowNegativeStock: true, businessName: 'Bakkal' });
  const category = await saveCategory(db, { name: 'Gıda' });
  const group = await saveCategory(db, { name: 'Şeker', parentId: category });
  const a = await createProduct(db, { ...product, categoryId: category, groupId: group });
  const b = await createProduct(db, { ...product, name: 'Peynir', barcodes: [], unit: 'kg', initialStock: 1500 });
  const c = await createProduct(db, { ...product, name: 'Hiç stoksuz', barcodes: [], initialStock: 0 });
  const supplier = await saveSupplier(db, { name: 'Toptancı' });
  const buy = (productId: number, quantity: number, unitPrice: number, day = today) =>
    createPurchase(db, { items: [{ productId, quantity, unitPrice }, { productId: b, quantity: 750, unitPrice: 9000 }], paymentMethod: 'transfer', paidAmount: 0, supplierId: supplier, invoiceNumber: `F${unitPrice}`, day });
  const sell = (productId: number, quantity: number, card = false) =>
    createSale(db, { items: [{ productId, quantity, unitPrice: 3000 }], payments: [{ method: card ? 'credit_card' : 'cash', amount: quantity * 3 }] });
  await buy(a, 10_000, 2500, addDays(today, -3));
  const purchase = await buy(a, 5000, 2700);
  await cancelPurchase(db, await buy(a, 5000, 2900));
  const sale = await sell(a, 24_000, true);
  await cancelSale(db, await sell(a, 3000));
  await sell(b, 4250); // eksiye düşer
  await createReturn(db, { saleId: sale, items: [{ saleItemId: (await getSaleItems(db, sale))[0].id, quantity: 2000, restockable: true }], refundMethod: 'cash', reason: 'Bozuk' });
  await adjustStock(db, { productId: a, type: 'waste', quantity: 1000, description: 'Kırık' });
  await saveStockCount(db, { lines: [{ productId: a, systemQuantity: (await getProduct(db, a))!.stock_quantity, countedQuantity: 9000 }], note: 'Raf' });
  await updateProduct(db, a, { ...product, categoryId: category, groupId: group, salePrice: 3500 });
  const row = (amount: number, minutes: number) => ({ line: 1, day: today, minutes, amount, number: null, group: 'card' as const, rawMethod: 'Kart' });
  await importTransactions(db, { type: 'pos', source: 'csv', rows: [row(72_000, 0), row(500, 1)] });
  await saveManualReport(db, { day: addDays(today, -1), type: 'register', total: 100, cash: 100 });
  const review = (await getDayDetail(db, today, 1))!.records.find((r) => r.candidates.length);
  if (review) await linkRecord(db, review.id, review.candidates[0].key);
  await saveDayNote(db, today, 1, 'other', 'Fark');
  await closeDay(db, today, 'Birinci');
  await closeDay(db, today, 'İkinci');
  return { a, b, c, sale, purchase };
}
const tablesOf = async (raw: RawDriver) => (await raw.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY rowid", [])).map((t) => t.name);

it('dolu V1 yedeği yükseltilince tek şubeli V2 verisiyle birebir aynı olur ve çalışmaya devam eder', async () => {
  const source = open();
  await migrate(source.raw);
  const ids = await fill(source.db);

  const old = open();
  await migrate(old.raw, 1);
  // V2 verisi V1 kolonlarıyla eski şemaya aktarılır.
  await old.raw.exec('PRAGMA foreign_keys = OFF');
  for (const table of await tablesOf(old.raw)) {
    const columns = (await old.raw.all<{ name: string }>(`PRAGMA table_info(${table})`, [])).map((c) => c.name);
    const rows = await source.raw.all<Row>(`SELECT ${columns.join(',')} FROM ${table}`, []);
    expect([table, rows.length > 0]).toEqual([table, true]);
    for (const r of rows) await old.raw.run(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map((c) => r[c]));
  }
  await old.raw.exec('PRAGMA foreign_keys = ON');
  await validateBackup(old.raw);

  // V1'de tutulmayan iki bilgi dışında (hareket–parti bağı, iade partisinin kökü) veri aynıdır.
  for (const table of await tablesOf(source.raw)) {
    if (table === 'branches' || table === 'movement_batches') continue;
    const read = async (raw: RawDriver) => (await raw.all<Row>(`SELECT * FROM ${table}`, [])).map((r) => ({ ...r, origin_id: null }));
    expect([table, await read(old.raw)]).toEqual([table, await read(source.raw)]);
  }
  expect(await old.raw.all('PRAGMA foreign_key_check', [])).toEqual([]);
  expect(await verifyStockIntegrity(old.db)).toEqual([]);

  const range = { from: addDays(today, -10), to: today };
  for (const type of REPORT_TYPES) {
    const strip = async (db: Db) => { const { doc, charts } = await loadReport(db, type, range, 'revenue'); return JSON.stringify([doc.stats, doc.tables.map((t) => t.rows), charts]); };
    expect([type, await strip(old.db)]).toEqual([type, await strip(source.db)]);
  }
  expect((await listClosings(old.db)).map((c) => [c.revision, c.branch_id, c.data.summary.netSales])).toEqual((await listClosings(source.db)).map((c) => [c.revision, c.branch_id, c.data.summary.netSales]));

  // Yükseltmeden önceki kayıtlar üzerinde işlem
  const [item] = await getSaleItems(old.db, ids.sale);
  await createReturn(old.db, { saleId: ids.sale, items: [{ saleItemId: item.id, quantity: 1000, restockable: true }], refundMethod: 'cash' });
  expect(await getPurchaseItems(old.db, ids.purchase)).toHaveLength(2);
  await closeDay(old.db, today);
  expect((await listClosings(old.db))[0]).toMatchObject({ revision: 3, branch_id: 0 });
  await adjustStock(old.db, { productId: ids.c, type: 'manual_in', quantity: 1000, expiryDate: addDays(today, 5) });
  expect(await verifyStockIntegrity(old.db)).toEqual([]);
  // Aynı POS dosyası yeniden gelince mükerrer sayılır
  expect(await importTransactions(old.db, { type: 'pos', source: 'csv', rows: [{ line: 1, day: today, minutes: 0, amount: 72_000, number: null, group: 'card', rawMethod: 'Kart' }] })).toMatchObject({ added: 0, duplicates: 1 });
});
