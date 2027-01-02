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
import { saveBranch, transferStock } from '@/services/branches';
import { addOpeningDebt, collectPayment, getBalance, saveCustomer } from '@/services/customers';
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

it('dolu V2 yedeği (şubeler, bölünmüş ödeme, iade, eşleştirme) yükseltilince hiçbir satır kaybolmaz ve veresiye çalışır', async () => {
  const source = open();
  await migrate(source.raw);
  const ids = await fill(source.db);
  const branch = await saveBranch(source.db, { name: 'Çarşı', kind: 'branch' });
  await transferStock(source.db, { fromBranchId: 1, toBranchId: branch, items: [{ productId: ids.a, quantity: 2000 }] });
  const split = await createSale(source.db, {
    branchId: branch, items: [{ productId: ids.a, quantity: 2000, unitPrice: 3000 }],
    payments: [{ method: 'cash', amount: 1000 }, { method: 'credit_card', amount: 4500, reference: '12' }, { method: 'other', amount: 500 }],
  });
  await createReturn(source.db, { saleId: split, items: [{ saleItemId: (await getSaleItems(source.db, split))[0].id, quantity: 1000, restockable: true }], refundMethod: 'transfer', branchId: 1 });

  const old = open();
  await migrate(old.raw, 2);
  await old.raw.exec('PRAGMA foreign_keys = OFF; DELETE FROM branches; DELETE FROM settings; DELETE FROM categories;');
  const tables = await tablesOf(old.raw);
  for (const table of tables) {
    const columns = (await old.raw.all<{ name: string }>(`PRAGMA table_info(${table})`, [])).map((c) => c.name);
    for (const r of await source.raw.all<Row>(`SELECT ${columns.join(',')} FROM ${table}`, [])) {
      await old.raw.run(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map((c) => r[c]));
    }
  }
  await old.raw.exec('PRAGMA foreign_keys = ON');
  // Kimlikler boşluklu olsa da korunur.
  await old.raw.exec("UPDATE sale_payments SET id = id + 100 WHERE payment_method = 'other'");
  const views = ['payment_facts', 'sale_facts'];
  const read = async (raw: RawDriver, names: string[]) => {
    const result: [string, Row[]][] = [];
    for (const name of names) result.push([name, (await raw.all<Row>(`SELECT * FROM ${name}`, [])).map(({ customer_id: _a, credit_amount: _b, is_credit: _c, ...r }) => r)]);
    return result;
  };
  const before = await read(old.raw, [...tables, ...views]);
  expect(before.filter(([name, rows]) => !rows.length && name !== 'notifications').map(([name]) => name)).toEqual([]);

  await validateBackup(old.raw);
  expect(await read(old.raw, [...tables, ...views])).toEqual(before);
  expect(await old.raw.all('PRAGMA foreign_key_check', [])).toEqual([]);
  expect(await old.raw.all("SELECT name FROM sqlite_master WHERE name LIKE '%_v2'", [])).toEqual([]);
  expect(await verifyStockIntegrity(old.db)).toEqual([]);

  // Yeni ödeme satırı eski bir kimliği yeniden kullanmaz; satış silinirse ödemesi de silinir (FK yerinde).
  const customer = await saveCustomer(old.db, { name: 'Ayşe Hanım' });
  const sale = await createSale(old.db, { customerId: customer, items: [{ productId: ids.a, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'credit', amount: 2000 }, { method: 'cash', amount: 1000 }] });
  expect(await old.db.get('SELECT MIN(id) > (SELECT MAX(id) FROM sale_payments WHERE sale_id <> ?) AS ok FROM sale_payments WHERE sale_id = ?', [sale, sale])).toEqual({ ok: 1 });
  await expect(old.db.run('INSERT INTO sale_payments (sale_id, payment_method, amount) VALUES (9999, ?, 1)', ['cash'])).rejects.toThrow('FOREIGN KEY');
  await addOpeningDebt(old.db, { customerId: customer, amount: 500 });
  await collectPayment(old.db, { customerId: customer, amount: 300, method: 'cash' });
  expect(await getBalance(old.db, customer)).toBe(2200);
  // Defterden önceki satışın iadesi borca dokunmaz.
  await createReturn(old.db, { saleId: split, items: [{ saleItemId: (await getSaleItems(old.db, split))[0].id, quantity: 1000, restockable: true }], refundMethod: 'cash' });
  expect(await getBalance(old.db, customer)).toBe(2200);
});
