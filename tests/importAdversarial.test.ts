import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { UPDATE_FIELDS } from '@/features/import/fields';
import { rejectedFile } from '@/features/import/files';
import { readProductFile } from '@/features/import/read';
import { exportProductList } from '@/features/import/service';
import { detectVatStyle, readAmount, readBarcodes, readQuantity, readVat } from '@/features/import/values';
import { listProducts } from '@/services/products';
import { createPurchase } from '@/services/purchases';
import { createSale } from '@/services/sales';
import { verifyStockIntegrity } from '@/services/stock';

import { addProduct, testDb } from './helpers';
import { prepare, run, texts, type RawCell } from './importHelpers';

const codes = (text: string, known: string[] = []) => {
  const { value, issues } = readBarcodes([text], (c) => known.includes(c));
  return issues.length ? 'hata' : value;
};

describe('barkod sessizce değişmez', () => {
  it('binlik ayraçlı uzun sayı parçalanmaz', () => {
    expect(codes('4.006.381.333.931')).toEqual(['4006381333931']);
    expect(codes('4,006,381,333,931.00')).toEqual(['4006381333931']);
    // Kontrol hanesi tutmuyorsa hangisi olduğu belli değildir
    expect(codes('8,690,504,123,456')).toBe('hata');
    expect(codes('8.690.504.123.456')).toBe('hata');
    expect(codes('111,222,333')).toEqual(['111', '222', '333']);
  });
  it('bilimsel gösterimin bütün yazımları', () => {
    for (const text of ['8,69E+12', '8.69E12', '8,69E12', '8.69E+012', '869E+10']) expect(codes(text), text).toBe('hata');
    expect(codes('4,006381333931E+012')).toEqual(['4006381333931']);
    expect(codes('12E5')).toEqual(['12E5']);
    expect(codes('12E+05', ['12E+05'])).toEqual(['12E+05']);
  });
  it('yan yana yazılmış barkodlar birleşmez, aralıklı yazılmış tek barkod bölünmez', () => {
    expect(codes('8690504123456 12345')).toEqual(['8690504123456', '12345']);
    expect(codes('8690504123456 - 8690504123463')).toEqual(['8690504123456', '8690504123463']);
    expect(codes('8 690504 123456')).toEqual(['8690504123456']);
    expect(codes('8690-5041-23456')).toEqual(['8690504123456']);
  });
  it('görünmeyen karakter ve metin işareti barkoda girmez', () => {
    expect(codes('\u200e8690504123456\u200b')).toEqual(['8690504123456']);
    expect(codes("'8690504123456")).toEqual(['8690504123456']);
  });
});

describe('sayılar', () => {
  it('simgeden sonraki eksi işareti kaybolmaz', () => {
    for (const text of ['₺-5', '-₺5', '5- TL', '(5,00 TL)', '−5']) expect(readAmount(text, 'unknown').issues[0]?.text, text).toBe('eksi olamaz');
  });
  it('aynı hücredeki iki sayı birleşmez', () => {
    for (const text of ['12 50', '10\n12', '10\n120', '12TL50', '12,50 13,50']) {
      expect(readAmount(text, 'unknown').value, text).toBeNull();
      expect(readQuantity(text, 'adet', 'unknown').value, text).toBeNull();
      expect(readQuantity(text, 'kg', 'unknown').value, text).toBeNull();
    }
    expect(readAmount('₺ 1 234 567,50', 'unknown').value).toBe(1_234_567_500_000);
    expect(readQuantity('1 250', 'adet', 'unknown').value).toBe(1_250_000);
  });
  it('0,20 yazılan sütunda yalnızca 1 belirsizdir', () => {
    const rows = [0.2, 20, 1].map((c, line) => ({ line, cells: [c] }));
    expect(rows.map((r) => readVat(r, 0, detectVatStyle(rows, 0)).value)).toEqual([2000, 2000, null]);
  });
});

describe('dosya biçimleri', () => {
  const book = (rows: string) => ({
    'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<x:worksheet><x:dimension ref="A1:XFD1048576"/><x:sheetData>${rows}</x:sheetData></x:worksheet>`,
  });
  const text = (t: string) => `<x:c t="inlineStr"><x:is><x:r><x:t>${t}</x:t></x:r></x:is></x:c>`;
  it('ters bölü ayraçlı arşiv, ad alanı ve hücre adresi olmayan satırlar', async () => {
    const files = book(`<x:row>${text('Ürün Adı')}${text('Fiyat')}</x:row><x:row>${text('Çay')}<x:c><x:v>1.005</x:v></x:c></x:row>`);
    const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name.replaceAll('/', '\\'), strToU8(xml)])));
    expect((await readProductFile(bytes)).tables[0].rows.map((r) => r.cells)).toEqual([['Ürün Adı', 'Fiyat'], ['Çay', 1.005]]);
  });
  it('boyutu küçük bildirilmiş şişirilmiş arşiv belleği doldurmaz', async () => {
    const bytes = zipSync({ 'xl/workbook.xml': strToU8('<workbook/>'), 'xl/worksheets/sheet1.xml': new Uint8Array(50 * 1024 * 1024) });
    await expect(readProductFile(bytes)).rejects.toThrow('çok büyük');
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    for (let i = 0; i < bytes.length - 30; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 1000, true);
    await expect(readProductFile(bytes)).rejects.toThrow();
  });
  it('iki sütunlu CSV’de kapanmamış tırnak ürünleri tek ada toplamaz', async () => {
    await expect(readProductFile(strToU8('Ürün Adı;Satış Fiyatı\n"Çay;1\nSu;2\n"Tuz;3\nUn;4'))).rejects.toThrow('tırnak');
  });
});

describe('plan', () => {
  it('“A/B” kategorisi ile A kategorisinin B grubu karışmaz', async () => {
    const db = await testDb();
    const { plan } = await run(db, 'Ürün Adı;Kategori;Ürün Grubu;Fiyat\nBir;A/B;;1\nİki;A;B;1');
    expect(plan.categories.map((c) => [c.name, c.parentName, c.count])).toEqual([['A', null, 1], ['A/B', null, 1], ['B', 'A', 1]]);
    expect((await listProducts(db)).map((p) => [p.name, p.category_name, p.group_name])).toEqual([['Bir', 'A/B', null], ['İki', 'A', 'B']]);
  });
  it('dosyadaki birim üründekinden farklıysa fiyat ve miktar değişikliği uyarır', async () => {
    const db = await testDb();
    await addProduct(db, { name: 'Un', unit: 'kg', barcodes: ['5'], initialStock: 1000 });
    const row = (unit: string) => `Ürün Adı;Barkod;Birim;Fiyat\nUn;5;${unit};0,05`;
    expect(texts((await prepare(db, row('gr'), { mode: 'update' })).plan.rows[0])).toContain('Dosyada birim g, uygulamada kg');
    expect(texts((await prepare(db, row('KG'), { mode: 'update' })).plan.rows[0])).toBe('');
  });
  it('Excel’in tarihe çevirdiği ad ve raf bildirilir', async () => {
    const { plan } = await prepare(await testDb(), [['Ürün Adı', 'Raf', 'Fiyat'], ['Çay', { v: 46401, s: 1 }, 5]]);
    expect(texts(plan.rows[0])).toContain('Raf / konum: hücrede tarih var');
  });
  it('belirsiz değer aktarılmayanlar dosyasından düzeltilmeden geçemez', async () => {
    const db = await testDb();
    const first = await prepare(db, 'Ürün Adı;Fiyat;KDV\nA;1.250;0,2\nB;12.50;1\nC;12,50;0,2\nD;;20');
    expect(first.plan.rows.map((r) => r.status)).toEqual(['rejected', 'rejected', 'new', 'rejected']);
    const again = await prepare(db, rejectedFile(first.plan, first.table, first.setup.layout, first.options)!, { allowMissingPrice: true });
    expect(again.plan.rows.map((r) => [r.name, r.status])).toEqual([['A', 'rejected'], ['B', 'rejected'], ['D', 'new']]);
  });
});

it('listede yalnızca fiyat değiştirilince başka hiçbir kayıt değişmez', async () => {
  const db = await testDb();
  let seed = 99;
  const random = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  const ids: number[] = [];
  for (let i = 0; i < 60; i++) {
    ids.push(await addProduct(db, { name: `Ürün ${i}`, barcodes: [`90${i}`, `80${i}`], unit: i % 3 ? 'adet' : 'kg', purchasePrice: random(50_000), salePrice: 1 + random(90_000), vatRate: [0, 100, 1000, 2000][i % 4], initialStock: random(5) * 1000, minimumStock: random(4) * 1000 }));
  }
  await createPurchase(db, { items: [{ productId: ids[1], quantity: 2000, unitPrice: 777 }], paymentMethod: 'cash' });
  await createSale(db, { items: [{ productId: ids[1], quantity: 1000, unitPrice: 1000 }], payments: [{ method: 'cash', amount: 1000 }] });
  const state = async () => {
    const products = await db.all<Record<string, unknown>>('SELECT * FROM products ORDER BY id');
    const rest = await Promise.all(['stock_movements', 'product_batches', 'product_stock', 'product_barcodes', 'sale_facts'].map((t) => db.all(`SELECT * FROM ${t}`)));
    return { prices: products.map((p) => p.sale_price), others: [products.map((p) => ({ ...p, sale_price: 0, updated_at: 0 })), rest] };
  };
  const before = await state();
  const wanted = new Map<string, number>();
  const { tables } = await readProductFile(await exportProductList(db));
  const sale = tables[0].rows[0].cells.indexOf('Satış fiyatı (₺)');
  const edited = tables[0].rows.map((r, i) => r.cells.map((cell, k): RawCell => {
    if (i && k === sale) {
      const price = 1 + random(99_999);
      wanted.set(String(r.cells[0]), price);
      return price / 100;
    }
    if (typeof cell === 'object') throw new Error('beklenmeyen tarih');
    return typeof cell === 'number' && r.percent?.includes(k) ? { v: cell, s: 2 } : cell;
  }));
  const { plan } = await run(db, edited, { mode: 'update', fields: [...UPDATE_FIELDS] });
  expect(plan.summary).toMatchObject({ rejected: 0, new: 0 });
  const after = await state();
  expect(after.prices).toEqual(ids.map((_, i) => wanted.get(`Ürün ${i}`)));
  expect(after.others).toEqual(before.others);
  expect(await verifyStockIntegrity(db)).toEqual([]);
});
