import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { strToU8, unzipSync, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Db, RawDriver } from '@/db/types';
import { toDay } from '@/lib/dates';
import { collectPayment, getBalance, saveCustomer } from '@/services/customers';
import { createSale } from '@/services/sales';
import { getSettings, updateSettings } from '@/services/settings';
import { saveSupplier } from '@/services/suppliers';

import { at, openConnections, phone, resetPhone } from './expoPhone';
import { addProduct } from './helpers';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', async () => (await import('./expoPhone')).fileSystem());
vi.mock('expo-sqlite', async () => (await import('./expoPhone')).expoSqlite());
vi.mock('expo-sharing', async () => (await import('./expoPhone')).sharing());
vi.mock('expo-crypto', async () => (await import('./expoPhone')).crypto());
vi.mock('expo-image-manipulator', () => ({}));

type App = Awaited<ReturnType<typeof startApp>>;
/** Uygulamayı yeni açılmış gibi yükler; modül durumu (açık bağlantı) sıfırlanır. */
async function startApp() {
  vi.resetModules();
  const [client, files, backup, safety] = await Promise.all([import('@/db/client'), import('@/db/files'), import('@/lib/backup'), import('@/lib/safetyCopy')]);
  return { ...client, ...files, ...backup, ...safety };
}
const DB = () => at('document/SQLite/stok.db');
const image = (name: string) => at('document/products', name);
const names = async (db: Db) => (await db.all<{ name: string }>('SELECT name FROM products ORDER BY id')).map((p) => p.name);
const ls = (path: string) => (existsSync(at(path)) ? readdirSync(at(path)).sort() : []);
const addImage = async (db: Db, id: number, name: string, content: string) => {
  mkdirSync(at('document/products'), { recursive: true });
  writeFileSync(image(name), content);
  await db.run('UPDATE products SET image_path = ? WHERE id = ?', [name, id]);
};
const sell = (db: Db, productId: number) =>
  createSale(db, { items: [{ productId, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 3000 }] });
/** Yedeği telefon dışına alır ve seçicinin önbelleğe kopyaladığı dosya gibi verir. */
async function takeBackup(app: App): Promise<Uint8Array> {
  await app.shareBackup();
  return phone.shared.pop()!.bytes;
}
const pick = (bytes: Uint8Array, name = 'secilen.zip') => { writeFileSync(at('cache', name), bytes); return { uri: `file://${at('cache', name)}` }; };
const restore = async (app: App, asset: { uri: string; keep?: boolean }, options?: Parameters<App['restoreBackup']>[1]) => {
  const opened = await app.openBackup(asset);
  try { await app.restoreBackup(opened, options); } finally { await opened.close(); }
};

let app: App;
let db: Db;
beforeEach(async () => {
  resetPhone();
  app = await startApp();
  db = await app.openAppDatabase();
});
/** Yedekte: Süt (fotoğraflı). Sonra telefonda: Ekmek (fotoğraflı) ve bir satış. */
async function shop() {
  const milk = await addProduct(db, { name: 'Süt', initialStock: 5000 });
  await addImage(db, milk, 'sut.jpg', 'süt fotoğrafı');
  const backup = await takeBackup(app);
  await new Promise((r) => setTimeout(r, 5));
  const bread = await addProduct(db, { name: 'Ekmek', initialStock: 5000 });
  await addImage(db, bread, 'ekmek.jpg', 'ekmek fotoğrafı');
  await db.run('UPDATE products SET image_path = NULL WHERE id = ?', [milk]);
  await sell(db, bread);
  return { backup, milk, bread };
}

describe('geri yükleme', () => {
  it('kayıtları ve görselleri getirir, önceki hali saklar, geri alınınca ikisi de döner', async () => {
    const { backup } = await shop();
    const opened = await app.openBackup(pick(backup));
    expect(opened.summary).toMatchObject({ products: 1, sales: 0 });
    expect(opened.live).toMatchObject({ products: 2, sales: 1, newSales: 1 });
    expect(opened.live!.lastRecordAt!).toBeGreaterThan(opened.summary.lastRecordAt!);
    await app.restoreBackup(opened);
    await opened.close();
    expect(await names(db)).toEqual(['Süt']);
    expect(ls('document/products')).toEqual(['sut.jpg']);
    expect(readFileSync(image('sut.jpg'), 'utf8')).toBe('süt fotoğrafı');
    expect(ls('cache').filter((f) => f.endsWith('.zip'))).toEqual([]);

    const copy = app.getSafetyCopy()!;
    expect(copy.size).toBeGreaterThan(0);
    await restore(app, { uri: copy.uri, keep: true }, { undo: true });
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
    expect((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sales'))!.n).toBe(1);
    expect(readFileSync(image('ekmek.jpg'), 'utf8')).toBe('ekmek fotoğrafı');
    // Geri almadan önceki hal de saklanır, tek kopya kalır.
    expect(ls('document/geri-alma')).toHaveLength(1);
    expect(app.getSafetyCopy()!.createdAt).toBeGreaterThanOrEqual(copy.createdAt);
    app.deleteSafetyCopy();
    expect(app.getSafetyCopy()).toBeNull();
    expect(phone.open).toBe(0);
    expect(openConnections()).toEqual([DB()]);
  });

  it('yedek zamanları telefona aittir; geri yükleme hatırlatmayı erteler, geri alma ertelemez', async () => {
    await shop();
    await updateSettings(db, { backupReminderDays: 0, businessName: 'Bakkal' });
    const backup = await takeBackup(app);
    const taken = (await getSettings(db)).fileBackupAt!;
    expect(Date.now() - taken).toBeLessThan(5000);
    await updateSettings(db, { backupReminderDays: 14, fileBackupAt: 42, businessName: 'Market' });
    await restore(app, pick(backup));
    const settings = await getSettings(db);
    expect(settings).toMatchObject({ backupReminderDays: 14, fileBackupAt: 42, businessName: 'Bakkal' });
    expect(Date.now() - settings.lastRestoreAt!).toBeLessThan(5000);
    await restore(app, { uri: app.getSafetyCopy()!.uri, keep: true }, { undo: true });
    expect(await getSettings(db)).toMatchObject({ businessName: 'Market', lastRestoreAt: null });
  });

  it('sayfalar aktarılırken hata olursa canlı veri, görseller ve önceki kopya aynen kalır', async () => {
    const { backup } = await shop();
    await restore(app, pick(backup));
    const before = app.getSafetyCopy();
    await addImage(db, await addProduct(db, { name: 'Ayran' }), 'ayran.jpg', 'ayran');
    await restore(app, { uri: before!.uri, keep: true }, { undo: true });
    const copy = ls('document/geri-alma');
    const images = ls('document/products');
    phone.failBackup = new Error('Error code 13: database or disk is full');
    await expect(restore(app, pick(backup))).rejects.toThrow('Error code 13');
    phone.failBackup = null;
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
    expect(await db.all('PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    expect(await db.all("SELECT 1 FROM settings WHERE key = 'restoreToken'")).toEqual([]);
    expect(ls('document/products')).toEqual(images);
    expect(ls('document/geri-alma')).toEqual(copy);
    await sell(db, 1);
  });

  it('aktarım bittikten sonra denetim sorgusu hata verirse önceki kayıtların kopyası silinmez', async () => {
    const { backup } = await shop();
    phone.failVerify = true;
    await restore(app, pick(backup));
    phone.failVerify = false;
    expect(await names(db)).toEqual(['Süt']);
    await restore(app, { uri: app.getSafetyCopy()!.uri, keep: true }, { undo: true });
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
  });

  it('görsel yazılamazsa veriye dokunulmaz', async () => {
    const { backup } = await shop();
    // Silinen ürün fotoğrafı yedekte var, telefonda yok.
    (await import('node:fs')).rmSync(image('sut.jpg'));
    phone.failWrite = /^sut/;
    await expect(restore(app, pick(backup))).rejects.toThrow('ENOSPC');
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
    expect(ls('document/products')).toEqual(['ekmek.jpg']);
    expect(ls('document/geri-alma')).toEqual([]);
  });

  it('kopyaya yer yoksa durur; kullanıcı isterse kopyasız yüklenir', async () => {
    const { backup } = await shop();
    phone.free = 10_000;
    await expect(restore(app, pick(backup))).rejects.toMatchObject({ code: 'copy_space' });
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
    phone.free = 1e12;
    phone.failWrite = /^hazirlaniyor/;
    await expect(restore(app, pick(backup))).rejects.toMatchObject({ code: 'copy_space' });
    expect(ls('document/geri-alma')).toEqual([]);
    Object.assign(phone, { failWrite: null, failMove: /^hazirlaniyor/ });
    await expect(restore(app, pick(backup))).rejects.toMatchObject({ code: 'copy_failed' });
    expect(ls('document/geri-alma')).toEqual([]);
    await restore(app, pick(backup), { copy: false });
    expect(await names(db)).toEqual(['Süt']);
    expect(app.getSafetyCopy()).toBeNull();
  });

  it('kayıt olmayan telefonda kopya alınmaz', async () => {
    const { backup } = await shop();
    resetPhone();
    app = await startApp();
    db = await app.openAppDatabase();
    await restore(app, pick(backup));
    expect(await names(db)).toEqual(['Süt']);
    expect(app.getSafetyCopy()).toBeNull();
  });

  it('yalnız tedarikçi girilmiş telefonda da kopya alınır', async () => {
    const { backup } = await shop();
    resetPhone();
    app = await startApp();
    db = await app.openAppDatabase();
    await saveSupplier(db, { name: 'Ege Gıda' });
    await restore(app, pick(backup));
    expect(app.getSafetyCopy()).not.toBeNull();
  });

  it('bozuk ya da yabancı dosya canlı veriye dokunmadan reddedilir, seçilen geçici dosya silinir', async () => {
    const { backup } = await shop();
    const broken = backup.slice();
    broken.fill(0, 300, 2000);
    for (const bytes of [broken, zipSync({ 'a.txt': strToU8('x') }), strToU8('zip değil '.repeat(20))]) {
      await expect(app.openBackup(pick(bytes))).rejects.toMatchObject({ name: 'AppError' });
      expect(existsSync(at('cache/secilen.zip'))).toBe(false);
    }
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
  });

  it('V1 yedeği yükseltilerek geri yüklenir', async () => {
    await shop();
    await restore(app, pick(zipSync({ 'stok.db': await v1Bytes() })));
    expect(await names(db)).toEqual(['Eski ürün']);
    expect(await db.all('PRAGMA user_version')).toEqual([{ user_version: app_version() }]);
    expect(await db.all('SELECT product_id, quantity FROM product_stock')).toEqual([{ product_id: 1, quantity: 3000 }]);
  });
  it('V2 yedeği geri yüklenir; veresiye defteri yedekle taşınır ve sonradan girilen tahsilat daha yeni sayılır', async () => {
    await shop();
    await restore(app, pick(zipSync({ 'stok.db': await v1Bytes(2) })));
    expect(await db.all('PRAGMA user_version')).toEqual([{ user_version: app_version() }]);
    expect(await names(db)).toEqual(['Eski ürün']);
    const customer = await saveCustomer(db, { name: 'Ayşe Hanım', promisedDay: toDay() });
    const productId = await addProduct(db, { initialStock: 5000 });
    await createSale(db, { customerId: customer, items: [{ productId, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'credit', amount: 3000 }] });
    const backup = await takeBackup(app);
    await new Promise((r) => setTimeout(r, 5));
    await collectPayment(db, { customerId: customer, amount: 1000, method: 'cash' });
    const opened = await app.openBackup(pick(backup));
    expect(opened.summary).toMatchObject({ customers: 1, sales: 1 });
    expect(opened.live!.lastRecordAt!).toBeGreaterThan(opened.summary.lastRecordAt!);
    await opened.close();
    expect(await getBalance(db, customer)).toBe(2000);
    await restore(app, pick(backup));
    expect(await getBalance(db, customer)).toBe(3000);
  });
});

const { migrate, SCHEMA_VERSION } = await import('@/db/schema');
const app_version = () => SCHEMA_VERSION;
function v1(path: string) {
  const sqlite = new DatabaseSync(path);
  const raw: RawDriver = {
    exec: async (sql) => void sqlite.exec(sql),
    run: async (sql, p) => { const r = sqlite.prepare(sql).run(...p); return { lastId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    all: async <T>(sql: string, p: (string | number | null)[]) => sqlite.prepare(sql).all(...p) as T[],
  };
  return { sqlite, raw };
}
async function fillV1(path: string, version = 1) {
  const { sqlite, raw } = v1(path);
  await migrate(raw, version);
  sqlite.exec(`INSERT INTO settings VALUES ('seeded', 'true');
    INSERT INTO products (name, search_name, stock_quantity, avg_cost_x100, created_at, updated_at) VALUES ('Eski ürün', 'eski urun', 3000, 200000, 1, 1);
    INSERT INTO stock_movements (product_id, movement_type, quantity, unit_cost_x100, cost_total, stock_after, day, created_at) VALUES (1, 'manual_in', 3000, 200000, 6000, 3000, '2026-01-01', 1);`);
  sqlite.close();
}
async function v1Bytes(version = 1) { await fillV1(at('cache/v1.db'), version); return new Uint8Array(readFileSync(at('cache/v1.db'))); }

describe('veritabanı açılamıyor', () => {
  const close = async () => { await app.withSqlite((s) => s.closeAsync()); app = await startApp(); };
  const damage = () => { const bytes = readFileSync(DB()); bytes.fill(0xff, 0, 8192); writeFileSync(DB(), bytes); };

  it('bozuk dosya açılmadan paylaşılır, yedekle değiştirilir ve silinmeden ayrılır', async () => {
    const { backup } = await shop();
    await close();
    damage();
    writeFileSync(`${DB()}-wal`, 'son işlemler');
    const original = readFileSync(DB());
    await expect(app.openAppDatabase()).rejects.toThrow(/Error code (11|26)/);
    expect(openConnections()).not.toContain(DB());
    writeFileSync(`${DB()}-wal`, 'son işlemler');

    await app.shareRawDatabase();
    const raw = phone.shared.pop()!.bytes;
    const files = unzipSync(raw);
    expect(Buffer.compare(files['ham-veri/stok.db'], original)).toBe(0);
    expect(Buffer.from(files['ham-veri/stok.db-wal']).toString()).toBe('son işlemler');
    await expect(app.openBackup(pick(raw))).rejects.toThrow('ham veritabanı');

    const opened = await app.openBackup(pick(backup));
    expect(opened.live).toBeNull();
    await opened.recover();
    await opened.close();
    db = app.getDb();
    expect(await names(db)).toEqual(['Süt']);
    await sell(db, 1);
    expect(existsSync(image('sut.jpg'))).toBe(true);
    const broken = app.getBrokenDatabase()!;
    expect(broken.files.map((f) => f.name.split('/')[1]).sort()).toEqual(['stok.db', 'stok.db-wal']);
    expect(Buffer.compare(await broken.files.find((f) => f.name.endsWith('stok.db'))!.file.bytes(), original)).toBe(0);
    await app.shareBrokenDatabase(broken);
    expect(Object.keys(unzipSync(phone.shared.pop()!.bytes))).toHaveLength(2);
    app.deleteBrokenDatabase();
    expect(app.getBrokenDatabase()).toBeNull();
  });

  it('telefondaki kopyadan kurtarılır', async () => {
    const { backup } = await shop();
    await restore(app, pick(backup));
    await close();
    damage();
    await expect(app.openAppDatabase()).rejects.toThrow();
    const copy = await app.openBackup({ uri: app.getSafetyCopy()!.uri, keep: true });
    await copy.recover({ undo: true });
    await copy.close();
    expect(await names(app.getDb())).toEqual(['Süt', 'Ekmek']);
    expect(app.getSafetyCopy()).not.toBeNull();
  });

  it('kurtarma yazarken ya da taşırken bozulursa eski dosya yerinde kalır, sonra yeniden denenir', async () => {
    const { backup } = await shop();
    await close();
    damage();
    const original = readFileSync(DB());
    await expect(app.openAppDatabase()).rejects.toThrow();
    for (const fail of [{ failWrite: /^stok-yeni/ }, { failMove: /^stok\.db$/ }]) {
      Object.assign(phone, fail);
      const opened = await app.openBackup(pick(backup));
      await expect(opened.recover()).rejects.toThrow();
      await opened.close();
      Object.assign(phone, { failWrite: null, failMove: null });
      expect(Buffer.compare(readFileSync(DB()), original)).toBe(0);
      expect(ls('document/SQLite').filter((f) => f.startsWith('stok-yeni'))).toEqual([]);
    }
    const opened = await app.openBackup(pick(backup));
    await opened.recover();
    await opened.close();
    expect(await names(app.getDb())).toEqual(['Süt']);
  });

  it('dosya değişirken kapanan uygulama boş veritabanı açmaz, işi tamamlar', async () => {
    const { backup } = await shop();
    await close();
    damage();
    phone.failMove = /^stok-yeni\.db$/;
    const opened = await app.openBackup(pick(backup));
    await expect(opened.recover()).rejects.toThrow();
    await opened.close();
    expect(existsSync(DB())).toBe(false);
    phone.failMove = null;
    app = await startApp();
    expect(await names(await app.openAppDatabase())).toEqual(['Süt']);
    expect(app.getBrokenDatabase()).not.toBeNull();
  });

  it('veritabanı açıkken kurtarma çalışmaz', async () => {
    const { backup } = await shop();
    const opened = await app.openBackup(pick(backup));
    await expect(opened.recover()).rejects.toMatchObject({ name: 'AppError' });
    await opened.close();
    expect(await names(db)).toEqual(['Süt', 'Ekmek']);
  });

  it('yükseltmeden önce kopya alınır, başarıda silinir, hatada korunur', async () => {
    await close();
    resetPhone();
    app = await startApp();
    await fillV1(DB());
    expect(await names(await app.openAppDatabase())).toEqual(['Eski ürün']);
    expect(ls('document/SQLite').filter((f) => f.includes('yukseltme'))).toEqual([]);

    resetPhone();
    app = await startApp();
    await fillV1(DB());
    // V2 bu tabloyu kendisi oluşturur; yükseltme yarıda hata verir.
    const { sqlite } = v1(DB());
    sqlite.exec('CREATE TABLE notifications (x)');
    sqlite.close();
    for (let i = 0; i < 2; i++) await expect(app.openAppDatabase()).rejects.toThrow('already exists');
    expect(ls('document/SQLite')).toContain('stok-yukseltme-oncesi.db');
    const check = new DatabaseSync(at('document/SQLite/stok-yukseltme-oncesi.db'));
    expect(check.prepare('SELECT name FROM products').all().map((r) => r.name)).toEqual(['Eski ürün']);
    check.close();
  });

  it('kopyaya yer yoksa yükseltme başlamaz, veri aynı kalır', async () => {
    await close();
    resetPhone();
    app = await startApp();
    await fillV1(DB());
    phone.failWrite = /yukseltme/;
    await expect(app.openAppDatabase()).rejects.toThrow('ENOSPC');
    const check = new DatabaseSync(DB());
    expect(check.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    check.close();
    phone.failWrite = null;
    expect(await names(await app.openAppDatabase())).toEqual(['Eski ürün']);
  });

  it('daha yeni sürümün veritabanı açıklamayla reddedilir', async () => {
    await db.run('PRAGMA user_version = 99');
    await close();
    await expect(app.openAppDatabase()).rejects.toMatchObject({ code: 'newer_db' });
  });
});

it('geri yükleme ve geri alma, önceki taslakları aynı işlemde geçersiz kılar', async () => {
  await shop();
  const bytes = await takeBackup(app);
  const scopes = [(await getSettings(db)).draftScope];
  await restore(app, pick(bytes));
  scopes.push((await getSettings(db)).draftScope);
  await restore(app, { uri: app.getSafetyCopy()!.uri, keep: true }, { undo: true });
  scopes.push((await getSettings(db)).draftScope);
  expect(scopes[0]).toBe('');
  expect(new Set(scopes).size).toBe(3);
});
