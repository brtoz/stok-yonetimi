/// <reference types="node" />
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/db/types';
import { rejectedFile, templateFile } from '@/features/import/files';
import { UPDATE_FIELDS as UPDATABLE } from '@/features/import/fields';
import { filterRows } from '@/features/import/plan';
import { bestTable, findHeader, readProductFile } from '@/features/import/read';
import { exportProductList, importProducts, loadSavedImports } from '@/features/import/service';
import { saveBranch, setBranchActive } from '@/services/branches';
import { listCategories, saveCategory } from '@/services/categories';
import { collectNotifications, saveNotificationSettings } from '@/services/notifications';
import { findByBarcode, getBarcodes, getProduct, listPriceHistory, listProducts, setProductActive } from '@/services/products';
import { cancelPurchase, createPurchase } from '@/services/purchases';
import { createSale } from '@/services/sales';
import { updateSettings } from '@/services/settings';
import { adjustStock, listMovements, verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';
import { cp1254, prepare, rawXlsx, run, shortRows, texts, write, type RawCell } from './importHelpers';

let db: Db;
beforeEach(async () => { db = await testDb(); });
const HEAD = 'Ürün Adı;Barkod;Satış Fiyatı';
const snapshot = async (d: Db) => {
  const tables = ['products', 'product_barcodes', 'categories', 'price_history', 'stock_movements', 'product_batches', 'product_stock', 'settings', 'counters'];
  return JSON.stringify(await Promise.all(tables.map((t) => d.all(`SELECT * FROM ${t}`))));
};

describe('yeni ürünler', () => {
  it('seçenekle çözülebilen engeller ayrıca sayılır', async () => {
    const text = `${HEAD};Birim\nA;8690504000013;;adet\nB;8690504000020;;teneke\nC;8690504000037;5;adet\nC;8690504000044;6;adet\n`;
    expect((await prepare(db, text)).plan.summary).toMatchObject({ new: 0, rejected: 4, missingPrice: 1, sameName: 2 });
    const solved = await prepare(db, text, { allowMissingPrice: true, allowSameName: true, units: { teneke: 'koli' } });
    expect(solved.plan.summary).toMatchObject({ new: 4, rejected: 0, missingPrice: 0, sameName: 0 });
  });

  it('dağınık bir kasa programı dosyası', async () => {
    const skt = { v: 46752, s: 1 };
    const rows: RawCell[][] = [
      ['ÖRNEK MARKET A.Ş.'], ['Stok listesi', null, { v: 46387, s: 1 }], [],
      ['BARKOD', 'STOK ADI', 'GRUBU', 'BİRİMİ', 'ALIŞ FİYATI', 'SATIŞ FİYATI', 'KDV %', 'MEVCUT', 'SKT', 'RAF'],
      [8690504123456, '  Çay   1 kg ', 'İçecek', 'AD', { formula: 'E1*2', v: 120.125 }, '₺179,90', { v: 0.01, s: 2 }, 24, skt, 'A-1'],
      ['8690504123463', { inline: 'Beyaz Peynir' }, 'ŞARKÜTERİ', 'KG', 220, '320 TL', '%1', '7,250', null, null],
      ['8690504123470', 'Ekmek', null, 'ADET', '12,50', '15', 1, -4, null, null],
      [null, 'GENEL TOPLAM', null, null, null, null, null, 27.25],
    ];
    const { plan, result } = await run(db, rows);
    expect(plan.summary).toMatchObject({ new: 3, rejected: 0, withStock: 2 });
    expect(plan.ignored).toEqual([{ line: 8, reason: 'Toplam satırı', text: 'GENEL TOPLAM · 27,25' }]);
    expect(plan.categories.map((c) => [c.name, c.count])).toEqual([['İçecek', 1], ['ŞARKÜTERİ', 1]]);
    expect(result).toMatchObject({ created: 3, updated: 0, categories: 2, withStock: 2 });
    expect(await findByBarcode(db, '8690504123456')).toMatchObject({
      name: 'Çay 1 kg', category_name: 'İçecek', unit: 'adet', purchase_price: 12013, sale_price: 17990, vat_rate: 100, stock_quantity: 24_000, avg_cost_x100: 1201300, location: 'A-1', track_expiry: 1,
    });
    expect(await findByBarcode(db, '8690504123463')).toMatchObject({ unit: 'kg', stock_quantity: 7250, sale_price: 32000, vat_rate: 100 });
    const bread = (await findByBarcode(db, '8690504123470'))!;
    expect(bread).toMatchObject({ stock_quantity: 0, purchase_price: 1250 });
    expect(texts(plan.rows[2])).toContain('Stok eksi');
    expect(await listMovements(db, { productId: bread.id })).toEqual([]);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
  it('Windows-1254 CSV, varsayılan KDV ve birim', async () => {
    await updateSettings(db, { defaultVatRate: 1000 });
    const { plan } = await run(db, cp1254('Ürün Adı;Barkod;Satış Fiyatı\r\nIğdır Şekeri;8690504123456;1.234,50\r\n'));
    expect((await listProducts(db))[0]).toMatchObject({ name: 'Iğdır Şekeri', sale_price: 123450, vat_rate: 1000, unit: 'adet', stock_quantity: 0 });
    expect(plan.notices.join(' ')).toMatch(/KDV oranı yok, varsayılan %10.*“adet”/);
  });
  it('eksik ve hatalı değerler nedeniyle yazılmaz, diğerleri yazılır', async () => {
    const { plan } = await prepare(db, [
      'Ürün Adı;Barkod;Satış Fiyatı;İndirimli fiyat;Birim;Stok;Min Stok;Max Stok;KDV;SKT',
      ';8690504123456;10;;;;;;;', 'Fiyatsız;;;;;;;;;', 'Sıfır;;0;;;;;;;', 'Bozuk fiyat;;on lira;;;;;;;', 'İndirim;;10;12;;;;;;',
      'Kesirli;;10;;AD;1,5;;;;', 'Birim;;10;;TENEKE;5;;;;', 'Aralık;;10;;;;10;5;;', 'Tarih;;10;;;3;;;;31.02.2027', 'Bilimsel;8,69E+12;10;;;;;;;', 'Sağlam;;10;;;;;;;',
    ].join('\n'));
    expect(plan.rows.map((r) => r.status)).toEqual([...Array(10).fill('rejected'), 'new']);
    expect(plan.rows.slice(0, 10).map((r) => r.messages.filter((m) => m.level === 'error').map((m) => m.text).join(' '))).toEqual([
      'Ürün adı boş.', 'Satış fiyatı yok.', 'Satış fiyatı yok.', expect.stringContaining('okunamadı'), expect.stringContaining('yüksek'),
      expect.stringContaining('tam sayı'), expect.stringContaining('“TENEKE” birimi tanınmadı'), expect.stringContaining('Maksimum'), expect.stringContaining('tarih'), expect.stringContaining('kısalttığı'),
    ]);
    expect(plan.unknownUnits).toEqual([{ key: 'teneke', text: 'TENEKE', count: 1 }]);
    expect(plan.rows[9].line).toBe(11);
  });
  it('kullanıcı seçimleri: birim karşılığı ve fiyatsız ürün', async () => {
    const text = 'Ürün Adı;Birim;Satış Fiyatı\nYağ;TENEKE;10\nFiyatsız;AD;';
    const { plan } = await prepare(db, text, { units: { teneke: 'koli' }, allowMissingPrice: true });
    expect(plan.rows.map((r) => [r.status, r.draft?.unit, r.draft?.salePrice])).toEqual([['new', 'koli', 1000], ['new', 'adet', 0]]);
    expect(plan.summary.warned).toBe(1);
    expect(filterRows(plan, 'warned').map((r) => r.name)).toEqual(['Fiyatsız']);
  });
  it('KDV hariç fiyat satırın oranıyla, yoksa varsayılanla çevrilir', async () => {
    const text = 'Ürün Adı;Alış Fiyatı;Satış Fiyatı;KDV\nA;100;200;10\nB;10,4167;200;';
    const { plan } = await prepare(db, text, { purchaseVat: 'excluded', saleVat: 'included' });
    expect(plan.rows.map((r) => [r.draft!.purchasePrice, r.draft!.salePrice])).toEqual([[11000, 20000], [1250, 20000]]);
    expect(texts(plan.rows[1])).toContain('varsayılan %20');
  });
  it('grup yalnızca kategoriyle; tek yerde bulunan grup kategorisini getirir', async () => {
    const food = await saveCategory(db, { name: 'Gıda' });
    const pasta = await saveCategory(db, { name: 'Makarna', parentId: food });
    const passive = await saveCategory(db, { name: 'Eski', isActive: false });
    const { plan } = await run(db, 'Ürün Adı;Kategori;Ürün Grubu;Fiyat\nA;GIDA;makarna;1\nB;;Makarna;1\nC;;Yok;1\nD;Gida;Bakliyat;1\nE;ESKİ;;1\nF;Yeni;Alt;1\nG;YENİ;ALT;');
    expect(plan.categories.map((c) => [c.name, c.parentName, c.count])).toEqual([['Yeni', null, 1], ['Alt', 'Yeni', 1], ['Bakliyat', 'Gıda', 1]]);
    const products = await listProducts(db);
    expect(products.slice(0, 2).map((p) => [p.category_id, p.group_id])).toEqual([[food, pasta], [food, pasta]]);
    expect(products.slice(2).map((p) => [p.category_name, p.group_name])).toEqual([[null, null], ['Gıda', 'Bakliyat'], ['Eski', null], ['Yeni', 'Alt']]);
    expect(products[4].category_id).toBe(passive);
    expect((await listCategories(db)).find((c) => c.id === passive)!.is_active).toBe(0);
  });
  it('baştaki sıfırı düşmüş barkod değiştirilmez: uyarı, kayıtlıysa engel', async () => {
    // 01234565 ve 012345678905 geçerli kodlardır
    await addProduct(db, { name: 'Sabun', barcodes: ['012345678905'] });
    const { plan } = await prepare(db, [['Ürün Adı', 'Barkod', 'Fiyat'], ['A', 1234565, 1], ['B', 12345678905, 1], ['C', 8690504123457, 1]]);
    expect(plan.rows.map((r) => r.status)).toEqual(['new', 'rejected', 'new']);
    expect(plan.rows[0].draft!.barcodes).toEqual(['1234565']);
    expect(texts(plan.rows[0])).toContain('01234565');
    expect(texts(plan.rows[1])).toContain('“Sabun”');
  });
  it('hesaplanmamış formül ve Excel hatası', async () => {
    const { plan } = await prepare(db, [['Ürün Adı', 'Satış Fiyatı', 'Marka'], ['A', { formula: 'B1*2' }, 'M'], ['B', 5, { error: '#N/A' }], ['C', { v: 45658, s: 1 }, null]]);
    expect(plan.rows.map(texts)).toEqual([expect.stringContaining('formülün sonucu'), expect.stringContaining('#N/A'), expect.stringContaining('01.01.2025')]);
  });
});

describe('dosya içi tekrar ve eşleştirme', () => {
  it('özdeş satırlar birleşir, çelişenler aktarılmaz', async () => {
    const { plan, result } = await run(db, `${HEAD};Stok\nÇay;8690504123456;10;5\nÇAY;8690504123456;10;5\nSu;111;5;1\nSu;111;6;1\nTuz;;3;\nTUZ;;3;\nUn;;3;\nUn;;4;`);
    expect(shortRows(plan)).toEqual([[2, 'new'], [3, 'merged'], [4, 'rejected'], [5, 'rejected'], [6, 'new'], [7, 'merged'], [8, 'rejected'], [9, 'rejected']]);
    expect(texts(plan.rows[2])).toContain('5. satırda farklı bilgilerle var (satış fiyatı)');
    expect(result).toMatchObject({ created: 2, merged: 2 });
    expect((await findByBarcode(db, '8690504123456'))!.stock_quantity).toBe(5000);
  });
  it('aynı ad farklı barkod: varsayılan engel, istenirse ayrı ürün', async () => {
    const text = `${HEAD}\nSakız;111;1\nSakız;222;1\nBaşka;333;1`;
    expect(shortRows((await prepare(db, text)).plan)).toEqual([[2, 'rejected'], [3, 'rejected'], [4, 'new']]);
    await run(db, text, { allowSameName: true });
    expect((await listProducts(db)).length).toBe(3);
    // İkinci aktarımda barkodla bulunurlar
    expect((await prepare(db, text)).plan.summary).toMatchObject({ unchanged: 3, new: 0, rejected: 0 });
  });
  it('kayıtlı ürünle eşleşme kuralları', async () => {
    const tea = await addProduct(db, { name: 'Çay', barcodes: ['111', '112'] });
    await addProduct(db, { name: 'Su', barcodes: ['222'] });
    const salt = await addProduct(db, { name: 'Tuz' });
    await addProduct(db, { name: 'Poşet' });
    await addProduct(db, { name: 'POŞET' });
    const old = await addProduct(db, { name: 'Eski', barcodes: ['999'] });
    await setProductActive(db, old, false);
    const { plan } = await prepare(db, `${HEAD}\nBaşka ad;112;31\nİki ürün;111,222;31\nçay;;31\nSU;555;31\nTuz;777;31\nPoşet;;31\nEski;999;31`, { mode: 'update', fields: ['sale', 'barcode'] });
    expect(plan.rows.map((r) => [r.status, r.productId])).toEqual([
      ['update', tea], ['rejected', null], ['merged', tea], ['rejected', null], ['update', salt], ['rejected', null], ['update', old],
    ]);
    const alone = (await prepare(db, `${HEAD}\nçay;;31`, { mode: 'update', fields: ['sale'] })).plan.rows[0];
    expect([alone.status, alone.productId]).toEqual(['update', tea]);
    expect(texts(plan.rows[1])).toContain('farklı ürünlerde kayıtlı');
    expect(texts(plan.rows[3])).toContain('başka barkodla kayıtlı');
    expect(plan.rows[4].changes.map((c) => c.field)).toEqual(['barcode', 'sale']);
    expect(texts(plan.rows[6])).toContain('pasif');
  });
  it('okunamayan barkod ada göre eşleşmez ve aynı adlı sağlam satırı engellemez', async () => {
    await addProduct(db, { name: 'Çay', barcodes: [] });
    const { plan } = await prepare(db, `${HEAD}\nÇay;8,69E+12;31\nÇay;;31`, { mode: 'update' });
    expect(plan.rows.map((r) => r.status)).toEqual(['rejected', 'update']);
  });
  it('yalnızca yeni eklerken kayıtlı ürüne karışan satır yeni ürün olmaz', async () => {
    await addProduct(db, { name: 'Çay Tomurcuk', barcodes: ['111'] });
    const { plan } = await prepare(db, `${HEAD}\nÇay;111;30\nÇay;;30\nSu;222;5`);
    expect(plan.rows.map((r) => r.status)).toEqual(['unchanged', 'rejected', 'new']);
  });
  it('satır başına bir barkod yazan dosyada kayıtlı ürün bir kez güncellenir', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['111', '112'] });
    const { plan } = await run(db, `${HEAD}\nÇay;111;40\nÇay;112;40`, { mode: 'update', fields: ['sale'] });
    expect(plan.rows.map((r) => r.status)).toEqual(['update', 'merged']);
    expect((await listPriceHistory(db, id)).filter((h) => h.kind === 'sale')).toHaveLength(2);
  });
});

describe('güncelleme', () => {
  it('varsayılan kip kayıtlı ürüne dokunmaz ama farkı bildirir', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['111'] });
    const before = await getProduct(db, id);
    const { plan, result } = await run(db, `${HEAD};Stok\nÇay;111;99;50\nYeni;222;5;1`);
    expect(plan.rows[0]).toMatchObject({ status: 'unchanged', differs: ['sale'], changes: [] });
    expect(plan.summary.differing).toBe(1);
    expect(result).toMatchObject({ created: 1, updated: 0 });
    expect(await getProduct(db, id)).toEqual(before);
    expect(plan.notices.join(' ')).toContain('stok sayımı');
  });
  it('yalnızca seçilen ve dolu alanlar değişir, geçmişe kaynağıyla yazılır', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['111'], brand: 'Marka', location: 'Raf 1', minimumStock: 3000, discountPrice: 2500, initialStock: 10_000 });
    const { plan } = await run(db, 'Barkod;Ürün Adı;Marka;Raf;Alış;Satış Fiyatı;Min Stok;Stok;İndirimli Fiyat\n111;Yeni Çay;;Raf 9;25;35;;999;', { mode: 'update', fields: ['brand', 'purchase', 'sale', 'minimum', 'discount'] });
    expect(plan.rows[0].changes).toEqual([
      { field: 'purchase', label: 'Alış fiyatı', from: '₺20,00', to: '₺25,00' }, { field: 'sale', label: 'Satış fiyatı', from: '₺30,00', to: '₺35,00' },
    ]);
    expect(await getProduct(db, id)).toMatchObject({ name: 'Çay', brand: 'Marka', location: 'Raf 1', minimum_stock: 3000, purchase_price: 2500, sale_price: 3500, discount_price: 2500, stock_quantity: 10_000, avg_cost_x100: 200_000 });
    expect((await listPriceHistory(db, id)).slice(0, 2).map((h) => [h.kind, h.old_price, h.new_price, h.source])).toEqual([['sale', 3000, 3500, 'Excel aktarımı'], ['purchase', 2000, 2500, 'Excel aktarımı']]);
  });
  it('maliyet kuralları ürün düzenlemeyle aynıdır', async () => {
    const empty = await addProduct(db, { name: 'Stoksuz', barcodes: ['1'] });
    const free = await addProduct(db, { name: 'Maliyetsiz', barcodes: ['2'], purchasePrice: 0, initialStock: 5000 });
    await run(db, 'Ürün Adı;Barkod;Alış\nStoksuz;1;25\nMaliyetsiz;2;7', { mode: 'update' });
    expect((await getProduct(db, empty))!.avg_cost_x100).toBe(250_000);
    expect((await getProduct(db, free))!.avg_cost_x100).toBe(70_000);
    expect(await db.get('SELECT unit_cost_x100 AS c FROM product_batches WHERE product_id = ?', [free])).toEqual({ c: 70_000 });
  });
  it('aktarımla verilen alış fiyatı, sonraki alışın iptalinde geri gelir', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['1'] });
    await run(db, 'Ürün Adı;Barkod;Alış\nÇay;1;25', { mode: 'update' });
    const purchase = await createPurchase(db, { items: [{ productId: id, quantity: 1000, unitPrice: 4000 }], paymentMethod: 'cash' });
    await cancelPurchase(db, purchase);
    expect((await getProduct(db, id))!.purchase_price).toBe(2500);
  });
  it('dosyadaki 0 fiyat kayıtlı fiyatı silmez; indirim çelişkisi engellenir', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['1'], discountPrice: 2500 });
    const zero = (await prepare(db, 'Ürün Adı;Barkod;Satış Fiyatı\nÇay;1;0', { mode: 'update' })).plan.rows[0];
    expect([zero.status, texts(zero)]).toEqual(['unchanged', 'Satış fiyatı dosyada 0, kayıtlı fiyat korunacak.']);
    const low = (await prepare(db, 'Ürün Adı;Barkod;Satış Fiyatı\nÇay;1;20', { mode: 'update' })).plan.rows[0];
    expect([low.status, texts(low)]).toEqual(['rejected', expect.stringContaining('düşük olmalı')]);
    expect(id).toBeGreaterThan(0);
  });
  it('hareketi olan ürünün birimi değişmez, olmayanınki değişir', async () => {
    const moved = await addProduct(db, { name: 'A', barcodes: ['1'], initialStock: 1000 });
    const fresh = await addProduct(db, { name: 'B', barcodes: ['2'] });
    const { plan } = await run(db, 'Ürün Adı;Barkod;Birim\nA;1;KG\nB;2;KG', { mode: 'update', fields: ['unit'] });
    expect(plan.rows.map((r) => r.status)).toEqual(['unchanged', 'update']);
    expect(texts(plan.rows[0])).toContain('stok hareketi var');
    expect([(await getProduct(db, moved))!.unit, (await getProduct(db, fresh))!.unit]).toEqual(['adet', 'kg']);
  });
  it('kategori değişince grup yeni kategorideki adaşına geçer, yoksa boşalır ve söylenir', async () => {
    const [a, b] = [await saveCategory(db, { name: 'A' }), await saveCategory(db, { name: 'B' })];
    const [ax, bx, ay] = [await saveCategory(db, { name: 'X', parentId: a }), await saveCategory(db, { name: 'X', parentId: b }), await saveCategory(db, { name: 'Y', parentId: a })];
    const one = await addProduct(db, { name: 'Bir', barcodes: ['1'], categoryId: a, groupId: ax });
    const two = await addProduct(db, { name: 'İki', barcodes: ['2'], categoryId: a, groupId: ay });
    const { plan } = await run(db, 'Ürün Adı;Barkod;Kategori\nBir;1;B\nİki;2;B', { mode: 'update', fields: ['category'] });
    expect([(await getProduct(db, one))!.group_id, (await getProduct(db, two))!.group_id]).toEqual([bx, null]);
    expect(texts(plan.rows[1])).toContain('“Y” grubu');
  });
  it('KDV hariç fiyatta satırda oran yoksa ürünün kendi oranı kullanılır', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['1'], vatRate: 100 });
    const { plan } = await run(db, 'Ürün Adı;Barkod;Satış Fiyatı (KDV Hariç)\nÇay;1;100', { mode: 'update', fields: ['sale'] });
    expect((await getProduct(db, id))!.sale_price).toBe(10_100);
    expect(texts(plan.rows[0])).toContain('%1');
  });
  it('pasif ürün güncellenir, açılmaz', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['1'] });
    await setProductActive(db, id, false);
    const { plan } = await run(db, `${HEAD}\nÇay;1;45`, { mode: 'update' });
    expect(await getProduct(db, id)).toMatchObject({ is_active: 0, sale_price: 4500 });
    expect(plan.notices.join(' ')).toContain('pasif kalacak');
  });
  it('yüzlerce fiyat değişikliği tek bildirim olur', async () => {
    await saveNotificationSettings(db, { notificationsEnabled: true, notifyPrice: true });
    for (let i = 0; i < 5; i++) await addProduct(db, { name: `Ürün ${i}`, barcodes: [`10${i}`], salePrice: 1000 });
    await collectNotifications(db);
    await run(db, `${HEAD}\n${[0, 1, 2, 3, 4].map((i) => `Ürün ${i};10${i};${20 + i}`).join('\n')}`, { mode: 'update' });
    expect((await collectNotifications(db)).filter((n) => n.kind === 'price').map((n) => n.title)).toEqual(['5 ürünün fiyatı değişti']);
    expect((await collectNotifications(db)).filter((n) => n.kind === 'price')).toEqual([]);
  });
  it('dosyada farklı olup seçilmemiş alanlar bildirilir, değişmez', async () => {
    const id = await addProduct(db, { name: 'Çay', barcodes: ['8690504000013'], salePrice: 1000, vatRate: 100 });
    const { plan } = await run(db, 'Ürün Adı;Barkod;Satış Fiyatı;KDV;Marka\nÇay;8690504000013;12;20;Yeni marka', { mode: 'update', fields: ['sale'] });
    expect(plan.rows[0].changes.map((c) => c.field)).toEqual(['sale']);
    expect(plan.skipped).toEqual([{ field: 'brand', count: 1 }, { field: 'vat', count: 1 }]);
    expect(await getProduct(db, id)).toMatchObject({ sale_price: 1200, vat_rate: 100, brand: null });
  });
});

describe('yazma', () => {
  const file = `${HEAD};Stok;Alış\nÇay;111;10;5;8\nSu;222;5;12;3`;
  it('aynı dosya ikinci kez ne ürün ne stok ekler', async () => {
    const first = await run(db, file);
    const after = await snapshot(db);
    const second = await prepare(db, file);
    expect(second.plan.summary).toMatchObject({ new: 0, update: 0, unchanged: 2 });
    await expect(write(db, second)).rejects.toMatchObject({ code: 'empty' });
    // Kaydet düğmesine ikinci kez basılması
    await expect(write(db, first)).rejects.toMatchObject({ code: 'plan_changed' });
    expect(await snapshot(db)).toBe(after);
    expect((await prepare(db, file, { mode: 'update', fields: [...UPDATABLE] })).plan.summary).toMatchObject({ update: 0, unchanged: 2 });
  });
  it('önizlemeden sonra değişen kayıt yazmayı durdurur, ilgisiz stok hareketi durdurmaz', async () => {
    const id = await addProduct(db, { name: 'Başka', barcodes: ['999'], initialStock: 5000 });
    const ready = await prepare(db, file);
    await adjustStock(db, { productId: id, type: 'waste', quantity: 1000 });
    await addProduct(db, { name: 'Su', barcodes: ['222'] });
    const before = await snapshot(db);
    await expect(write(db, ready)).rejects.toMatchObject({ code: 'plan_changed' });
    expect(await snapshot(db)).toBe(before);
    const again = await prepare(db, file);
    await adjustStock(db, { productId: id, type: 'waste', quantity: 1000 });
    expect(await write(db, again)).toMatchObject({ created: 1, unchanged: 1 });
  });
  it('ortada çıkan hata her şeyi geri alır', async () => {
    const ready = await prepare(db, `${HEAD};Kategori;Stok\n${Array.from({ length: 30 }, (_, i) => `Ürün ${i};${1000 + i};5;Yeni;3`).join('\n')}`);
    await db.run("CREATE TRIGGER bozuk BEFORE INSERT ON product_batches WHEN (SELECT COUNT(*) FROM products) = 20 BEGIN SELECT RAISE(ABORT, 'disk'); END");
    const before = await snapshot(db);
    await expect(write(db, ready)).rejects.toThrow('disk');
    expect(await snapshot(db)).toBe(before);
    await db.run('DROP TRIGGER bozuk');
    expect(await write(db, ready)).toMatchObject({ created: 30, categories: 1 });
  });
  it('yazarken durdurulursa hiçbir şey kalmaz', async () => {
    const ready = await prepare(db, `${HEAD}\n${Array.from({ length: 2000 }, (_, i) => `Ürün ${i};${1000 + i};5`).join('\n')}`);
    const signal = { aborted: false };
    await expect(importProducts(db, { table: ready.table, layout: ready.setup.layout, options: ready.options, plan: ready.plan }, { signal, onProgress: (r) => { if (r > 0.3) signal.aborted = true; } })).rejects.toMatchObject({ code: 'cancelled' });
    expect(await listProducts(db)).toEqual([]);
  });
  it('stok seçilen şubeye yazılır; kapalı şubede hiçbir şey yazılmaz', async () => {
    const depot = await saveBranch(db, { name: 'Depo', kind: 'warehouse' });
    await run(db, file, { branchId: depot });
    const tea = (await findByBarcode(db, '111', depot))!;
    expect([tea.branch_stock, (await findByBarcode(db, '111'))!.branch_stock, tea.stock_quantity]).toEqual([5000, 0, 5000]);
    expect(await listMovements(db, { productId: tea.id })).toMatchObject([{ branch_id: depot, movement_type: 'manual_in', reference_type: 'opening', unit_cost_x100: 80_000 }]);
    expect(await verifyStockIntegrity(db)).toEqual([]);
    const closed = await saveBranch(db, { name: 'Kapalı', kind: 'branch' });
    await setBranchActive(db, closed, false);
    await expect(run(db, `${HEAD};Stok\nTuz;333;5;1`, { branchId: closed })).rejects.toMatchObject({ code: 'closed_branch' });
    expect(await findByBarcode(db, '333')).toBeNull();
  });
  it('SKT ve parti başlangıç stokuna yazılır, satışta tarihi yakın olan önce çıkar', async () => {
    await run(db, 'Ürün Adı;Barkod;Satış Fiyatı;Alış;Stok;SKT;Parti No\nSüt;1;10;8;5;15.03.2027;L1\nTarihli;2;10;8;;03.2027;');
    const milk = (await findByBarcode(db, '1'))!;
    await adjustStock(db, { productId: milk.id, type: 'manual_in', quantity: 5000, expiryDate: '2027-01-20' });
    await createSale(db, { items: [{ productId: milk.id, quantity: 6000, unitPrice: 1000 }], payments: [{ method: 'cash', amount: 6000 }] });
    expect(await db.all('SELECT expiry_date, batch_number, remaining FROM product_batches WHERE product_id = ? ORDER BY expiry_date', [milk.id])).toEqual([
      { expiry_date: '2027-01-20', batch_number: null, remaining: 0 }, { expiry_date: '2027-03-15', batch_number: 'L1', remaining: 4000 },
    ]);
    expect(milk.track_expiry).toBe(1);
    expect(await verifyStockIntegrity(db)).toEqual([]);
  });
  it('son sütun seçimleri hatırlanır', async () => {
    await run(db, file, { purchaseVat: 'excluded' });
    expect(await loadSavedImports(db)).toMatchObject([{ columns: { name: [0], barcode: [1], sale: [2], stock: [3], purchase: [4] }, purchaseVat: 'excluded' }]);
    await updateSettings(db, { productImports: 'bozuk' as never });
    expect(await loadSavedImports(db)).toEqual([]);
  });
});

describe('dışa aktarım, şablon ve aktarılmayanlar', () => {
  const everything = { mode: 'update' as const, fields: [...UPDATABLE] };
  async function shop() {
    const c = await saveCategory(db, { name: 'İçecek & <Gıda>' });
    const g = await saveCategory(db, { name: 'Çay; kahve', parentId: c });
    await addProduct(db, { name: 'Çay "özel"\u00a0 5_x0041_', barcodes: ['8690504123456', '012345678905', 'A;B', 'X Y/1'], categoryId: c, groupId: g, brand: 'Ğ', description: 'İki\nsatır; "tırnak"', location: 'Raf 1', purchasePrice: 1001, salePrice: 1999, discountPrice: 1005, vatRate: 1825, minimumStock: 1000, maximumStock: 9000, initialStock: 3000, initialExpiry: '2027-05-01', initialBatchNumber: '007', trackExpiry: true });
    await addProduct(db, { name: '1.250', barcodes: ['7'], unit: 'kg', purchasePrice: 29, salePrice: 57, vatRate: 700, initialStock: 1234, minimumStock: 1 });
    await addProduct(db, { name: '=SUM(A1)', barcodes: ['0012'], salePrice: 0, purchasePrice: 0, vatRate: 0 });
    await addProduct(db, { name: "'Tırnaklı", barcodes: [], salePrice: 123456789, purchasePrice: 1, vatRate: 500 });
    await setProductActive(db, await addProduct(db, { name: 'Pasif', barcodes: ['55'] }), false);
  }
  it('dışa aktarılan liste değişmeden geri okunur', async () => {
    await shop();
    const bytes = await exportProductList(db);
    const { plan, setup } = await prepare(db, bytes, everything);
    expect(Object.keys(setup.layout.mapping)).toHaveLength(17);
    expect(plan.rows.map((r) => [r.name, r.status, r.changes])).toEqual(plan.rows.map((r) => [r.name, 'unchanged', []]));
    expect(plan.rows).toHaveLength(5);
  });
  it('boş uygulamaya aktarınca aynı ürünler oluşur', async () => {
    await shop();
    const source = await listProducts(db);
    const codes = await Promise.all(source.map((p) => getBarcodes(db, p.id)));
    const bytes = await exportProductList(db);
    db = await testDb();
    await run(db, bytes, { allowMissingPrice: true });
    const copy = (await listProducts(db)).filter((p) => p.name !== 'Pasif');
    const pick = (p: (typeof source)[number]) => [p.name.replace(/\s+/g, ' '), p.brand, p.description, p.category_name, p.group_name, p.unit, p.purchase_price, p.sale_price, p.discount_price, p.vat_rate, p.minimum_stock, p.maximum_stock, p.location, p.stock_quantity, p.avg_cost_x100, p.track_expiry];
    expect(copy.map(pick)).toEqual(source.map(pick));
    expect((await getBarcodes(db, copy.find((p) => p.brand === 'Ğ')!.id)).slice(0, 2)).toEqual(codes[source.findIndex((p) => p.brand === 'Ğ')].slice(0, 2));
    expect(await db.get("SELECT expiry_date, batch_number FROM product_batches WHERE expiry_date IS NOT NULL")).toEqual({ expiry_date: '2027-05-01', batch_number: '007' });
  });
  it('rastgele fiyatlar Excel sayısına çevrilip kuruşu kuruşuna döner', async () => {
    let seed = 42;
    const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let i = 0; i < 400; i++) await addProduct(db, { name: `Ürün ${i}`, barcodes: [String(5000 + i)], unit: i % 3 ? 'adet' : 'kg', purchasePrice: random(10 ** (1 + (i % 9))), salePrice: 1 + random(10 ** (1 + (i % 9))), vatRate: random(4000), minimumStock: i % 3 ? random(99) * 1000 : random(99_999) });
    const { plan } = await prepare(db, await exportProductList(db), everything);
    expect(plan.rows.filter((r) => r.status !== 'unchanged').map((r) => [r.name, r.changes, texts(r)])).toEqual([]);
  });
  it('parti bilgisi birden çok partide boş kalır', async () => {
    const id = await addProduct(db, { name: 'Süt', barcodes: ['1'], initialStock: 1000, initialExpiry: '2027-05-01' });
    await adjustStock(db, { productId: id, type: 'manual_in', quantity: 1000, expiryDate: '2027-06-01' });
    const { tables } = await readProductFile(await exportProductList(db));
    expect(tables[0].rows[1].cells[15] ?? '').toBe('');
  });
  it('şablon tanınır, örnek satırları aktarılmaz', async () => {
    const { tables } = await readProductFile(templateFile('2026-12-31'));
    expect([tables[bestTable(tables)].name, findHeader(tables[1])]).toEqual(['Ürünler', null]);
    const { plan, setup } = await prepare(db, templateFile('2026-12-31'));
    expect(Object.keys(setup.layout.mapping)).toHaveLength(17);
    expect(plan.rows).toEqual([]);
    expect(plan.ignored.map((r) => r.reason)).toEqual(Array(3).fill('Örnek satır'));
  });
  it('aktarılmayan satırlar nedenleriyle iner, düzeltilince aktarılır', async () => {
    const first = await run(db, 'Kod;Barkod;Barkod 2;Ürün Adı;Birim;Alış Fiyatı (KDV Hariç);Satış Fiyatı;Stok;KDV\n1;111;112;Çay;AD;10;15;24,000;10\n2;333;334;Su;AD;1,5;;12,500;10\n3;8,69E+12;;Tuz;KASA;2;3;0,750;20');
    expect(first.result).toMatchObject({ created: 1, rejected: 2 });
    const bytes = rejectedFile(first.plan, first.table, first.setup.layout, first.options)!;
    const { tables } = await readProductFile(bytes);
    expect(tables[0].rows[0].cells).toEqual(['Ürün adı', 'Barkod', 'Birim', 'Alış fiyatı (KDV hariç)', 'Satış fiyatı (₺)', 'KDV oranı', 'Stok miktarı', 'Aktarılmama nedeni', 'Dosyadaki satır']);
    expect(tables[0].rows[1].cells.slice(0, 6)).toEqual(['Su', '333; 334', 'AD', 1.5, '', 0.1]);
    expect(tables[0].rows[1].cells[7]).toContain('Satış fiyatı yok.');
    expect(tables[0].rows[2].cells[1]).toBe('8,69E+12');
    const again = await prepare(db, bytes, { allowMissingPrice: true });
    expect(again.options.purchaseVat).toBe('excluded');
    expect(again.plan.rows.map(texts)[1]).toContain('kısalttığı');
    expect(rejectedFile({ ...first.plan, rows: [] }, first.table, first.setup.layout, first.options)).toBeNull();
  });
  it('15 haneden uzun barkod sayısı aktarılmayanlar dosyasında geçerli barkoda dönüşmez', async () => {
    const first = await prepare(db, [['Ürün Adı', 'Barkod', 'Fiyat'], ['A', 12345678901234500, 1]]);
    const again = await prepare(db, rejectedFile(first.plan, first.table, first.setup.layout, first.options)!);
    expect(again.plan.rows[0].status).toBe('rejected');
  });
});

describe('rastgele dosyalar', () => {
  it('ikinci aktarımda yeni ürün, stok ya da değişiklik çıkmaz', async () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    const pick = <T>(items: T[]): T => items[random(items.length)];
    for (let round = 0; round < 60; round++) {
      db = await testDb();
      for (let i = 0; i < random(4); i++) {
        const barcodes = [pick(['', '1', '2', '3'])].filter(Boolean);
        if (!(await Promise.all(barcodes.map((b) => findByBarcode(db, b)))).some(Boolean)) await addProduct(db, { name: pick(['Çay', 'Su', 'Tuz', 'ÇAY']), barcodes, initialStock: random(3) * 1000, discountPrice: pick([null, 2000]) });
      }
      const row = () => [pick(['Çay', 'çay', 'Su', 'Tuz', 'Un', '']), pick(['', '1', '2', '3', '4', '1;4', '2;5']), pick(['10', '10', '30', '12,5', '']), pick(['', '5', '15']), pick(['', 'A', 'a', 'B']), pick(['', 'G', 'H']), pick(['', '3', '3', '-1']), pick(['', '2'])].join('\t');
      const text = ['Ürün Adı\tBarkod\tSatış Fiyatı\tİndirimli Fiyat\tKategori\tÜrün Grubu\tStok\tMin Stok', ...Array.from({ length: 1 + random(7) }, row)].join('\n');
      // Ad güncellenirse eski adı taşıyan başka bir satır sonradan haklı olarak yeni ürün sayılabilir.
      const patch = { mode: pick(['new', 'update'] as const), fields: UPDATABLE.filter((f) => f !== 'name'), allowSameName: random(2) === 1, allowMissingPrice: random(2) === 1 };
      const first = await prepare(db, text, patch);
      if (!first.plan.summary.new && !first.plan.summary.update) continue;
      const before = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM products'))!.n;
      await write(db, first);
      const label = `${JSON.stringify(patch)}\n${text}`;
      expect((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM products'))!.n, label).toBe(before + first.plan.summary.new);
      const second = await prepare(db, text, patch);
      expect(second.plan.summary, label).toMatchObject({ new: 0, update: 0 });
      expect(await verifyStockIntegrity(db), label).toEqual([]);
      expect(await db.all('SELECT p.id FROM products p LEFT JOIN categories g ON g.id = p.group_id WHERE p.group_id IS NOT NULL AND g.parent_id IS NOT p.category_id'), label).toEqual([]);
    }
  }, 30_000);
});

describe('büyük liste', () => {
  it('5.000 ürün okuma, plan, yazma, dışa aktarma ve ikinci plan', async () => {
    const rows: RawCell[][] = [['Barkod', 'Ürün Adı', 'Kategori', 'Birim', 'Alış Fiyatı', 'Satış Fiyatı', 'KDV', 'Stok', 'SKT']];
    for (let i = 0; i < 5000; i++) rows.push([8690000000000 + i * 7, `Ürün ${i} çeşidi`, `Kategori ${i % 40}`, 'ADET', 10 + (i % 90) / 4, 20 + (i % 90) / 4, { v: 0.2, s: 2 }, i % 50, i % 4 ? null : { v: 46400 + (i % 300), s: 1 }]);
    const bytes = rawXlsx([{ name: 'S', rows }]);
    const time = async <T>(name: string, job: () => Promise<T>) => {
      const start = performance.now();
      const value = await job();
      const ms = Math.round(performance.now() - start);
      return { name, value, ms };
    };
    const read = await time('okuma', () => readProductFile(bytes));
    const plan = await time('okuma + plan', () => prepare(db, bytes));
    expect(plan.value.plan.summary).toMatchObject({ new: 5000, rejected: 0 });
    let steps = 0;
    const p = plan.value;
    const saved = await time('yazma', () => importProducts(db, { table: p.table, layout: p.setup.layout, options: p.options, plan: p.plan }, { onProgress: () => { steps++; } }));
    expect(steps).toBeGreaterThan(5);
    expect(saved.value).toMatchObject({ created: 5000, categories: 40 });
    const exported = await time('dışa aktarma', () => exportProductList(db));
    const second = await time('ikinci plan', () => prepare(db, exported.value, everything()));
    expect(second.value.plan.summary).toMatchObject({ unchanged: 5000, update: 0, new: 0 });
    expect((await prepare(db, exported.value, { mode: 'update', fields: [] })).plan.skipped).toEqual([]);
    expect(await verifyStockIntegrity(db)).toEqual([]);
    // Bol paylı sınır: makine yükü testi düşürmesin, satır başına tam tarama yakalansın
    for (const t of [read, plan, saved, exported, second]) expect(t.ms, t.name).toBeLessThan(15_000);
  }, 60_000);
  const everything = () => ({ mode: 'update' as const, fields: [...UPDATABLE] });
  it('sınırı aşan liste açık bir hata verir', async () => {
    await expect(prepare(db, `${HEAD}\n${Array.from({ length: 10_001 }, (_, i) => `Ürün ${i};;1`).join('\n')}`)).rejects.toThrow('dosyayı bölün');
  });
});
