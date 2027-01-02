import { strToU8 } from 'fflate';
import { describe, expect, it } from 'vitest';

import { assignColumn, assignColumns, guessMapping, headerVat } from '@/features/import/fields';
import { bestTable, columnsOf, detectLayout, headerSignature, readProductFile, rememberSetup, setupFor } from '@/features/import/read';
import { detectNumberStyle, detectVatStyle, readAmount, readBarcodes, readQuantity, readVat, unitOf } from '@/features/import/values';
import { parseMoney, parseQty } from '@/lib/numbers';
import { parseCsv } from '@/lib/tableFile';

import { cp1254, rawXlsx } from './importHelpers';

describe('başlık tanıma', () => {
  const guess = (text: string) => guessMapping(text.split(';'));
  it('uygulamanın kendi sütunları', () => {
    expect(guess('Ürün adı;Barkod;Kategori;Ürün grubu;Marka;Birim;Alış fiyatı (₺);Satış fiyatı (₺);İndirimli fiyat (₺);KDV oranı;Stok miktarı;Minimum stok;Maksimum stok;Raf / konum;Açıklama;Son kullanma tarihi;Parti no;Durum'))
      .toEqual({ name: [0], barcode: [1], category: [2], group: [3], brand: [4], unit: [5], purchase: [6], sale: [7], discount: [8], vat: [9], stock: [10], minimum: [11], maximum: [12], location: [13], description: [14], expiry: [15], batch: [16] });
  });
  it('yaygın kasa ve muhasebe programı başlıkları', () => {
    expect(guess('STOK KODU;STOK ADI;BARKOD NO;GRUBU;BİRİMİ;ALIŞ FİYATI 1;SATIŞ FİYATI 1;SATIŞ FİYATI 2;KDV %;MEVCUT')).toEqual({ name: [1], barcode: [2], category: [3], unit: [4], purchase: [5], sale: [6], vat: [8], stock: [9] });
    expect(guess('Barkod;Ürün İsmi;Ana Grup;Alt Grup;Br.;Maliyet;Perakende Fiyat;K.D.V. Oranı;Kalan Miktar;Kritik Stok;S.K.T.;Lot No')).toEqual({ barcode: [0], name: [1], category: [2], group: [3], unit: [4], purchase: [5], sale: [6], vat: [7], stock: [8], minimum: [9], expiry: [10], batch: [11] });
    expect(guess('Malın Cinsi;Miktar;Birim Fiyat;Tutar')).toEqual({ name: [0], stock: [1], sale: [2] });
    expect(guess('Barkod;Açıklama;Fiyat')).toEqual({ barcode: [0], name: [1], sale: [2] });
    expect(guess('PRODUCT NAME;BARCODE;CATEGORY;COST PRICE;SALE PRICE;QUANTITY')).toEqual({ name: [0], barcode: [1], category: [2], purchase: [3], sale: [4], stock: [5] });
  });
  it('fiyat sözcüğü olmayan alış ve satış başlıkları', () => {
    expect(guess('STOK ADI;SATIŞ 1;SATIŞ 2;SON ALIŞ;SON ALIŞ TARİHİ;KDV GRUBU')).toEqual({ name: [0], sale: [1], purchase: [3] });
  });
  it('örnek değerler Excel’de göründüğü gibi yazılır', () => {
    const [table] = [{ name: 'x', rows: [{ line: 1, cells: ['Ad', 'Fiyat', 'KDV', 'Barkod'] }, { line: 2, cells: ['Çay', 89.9 * 1.1, 0.2, 8690504000013], percent: [2] }, { line: 3, cells: ['Su', 1.25, 20, 'a'.repeat(90)], percent: [2] }] }];
    expect(columnsOf(table, 0).map((c) => c.sample)).toEqual(['Çay, Su', '98,89, 1,25', '%20, %20', `8690504000013, ${'a'.repeat(64)}…`]);
  });
  it('birden çok barkod sütunu; barkod tipi barkod değildir', () => {
    expect(guess('Ürün Adı;Barkod 1;Barkod 2;Barkod Tipi;Alternatif Barkod;Satış Fiyatı').barcode).toEqual([1, 2, 4]);
  });
  it('tutar, miktar ve tarih gibi benzer başlıkları fiyat sanmaz', () => {
    expect(guess('Ürün Adı;Satış Tutarı;Satış Miktarı;Alış Tarihi;Stok Değeri;Satış Fiyatı;KDV Tutarı;Grup Kodu')).toEqual({ name: [0], sale: [5] });
  });
  it('KDV dahil/hariç başlıktan okunur, iki fiyattan dahil olan seçilir', () => {
    expect([headerVat('Alış Fiyatı (KDV Hariç)'), headerVat("KDV'siz Alış"), headerVat('K.D.V. Dahil Satış'), headerVat('Satış KDV')]).toEqual(['excluded', 'excluded', 'included', null]);
    expect(guess('Ürün Adı;KDV Hariç Satış Fiyatı;KDV Dahil Satış Fiyatı').sale).toEqual([2]);
    const setup = setupFor(parseCsv('Ürün Adı;Alış Fiyatı (KDV Hariç);Satış Fiyatı\nA;1;2'));
    expect([setup.purchaseVat, setup.saleVat]).toEqual(['excluded', 'included']);
  });
  it('bir sütun tek alanda kullanılır', () => {
    const mapping = assignColumn({ name: [0], sale: [1] }, 'purchase', 1);
    expect(mapping).toEqual({ name: [0], purchase: [1] });
    expect(assignColumns(mapping, 'barcode', [0, 2])).toEqual({ barcode: [0, 2], purchase: [1] });
    expect(assignColumn(mapping, 'name', null)).toEqual({ purchase: [1] });
  });
});

describe('dosya ve sayfa', () => {
  it('üstteki birleşik başlığı atlar, en dolu ürün sayfasını seçer', async () => {
    const { tables } = await readProductFile(rawXlsx([
      { name: 'Özet', rows: [['Rapor'], ...Array.from({ length: 9 }, (_, i) => [`satır ${i}`, i])] },
      { name: 'Az', rows: [['Ürün Adı', 'Satış Fiyatı'], ['A', 1]] },
      { name: 'Ürünler', merge: 'A1:C1', rows: [['ÖRNEK MARKET ÜRÜN LİSTESİ'], ['Tarih', { v: 46387, s: 1 }], [], ['Barkod', { inline: 'Ürün Adı' }, 'Satış Fiyatı'], [8690504123456, 'Çay', 10], ['x', 'Şeker', 5]] },
    ]));
    expect(bestTable(tables)).toBe(2);
    const layout = detectLayout(tables[2]);
    expect([tables[2].rows[layout.header!].line, layout.mapping]).toEqual([4, { barcode: [0], name: [1], sale: [2] }]);
    expect(columnsOf(tables[2], layout.header)[1]).toEqual({ index: 1, name: 'Ürün Adı', sample: 'Çay, Şeker' });
  });
  it('başlıksız dosyada sütunlar elle seçilebilir', async () => {
    const { tables } = await readProductFile(strToU8('8690504123456;Çay;10,50\n8690504123463;Şeker;7,25'));
    expect(detectLayout(tables[0])).toEqual({ header: null, mapping: {} });
    expect(columnsOf(tables[0], null).map((c) => c.name)).toEqual(['Sütun 1', 'Sütun 2', 'Sütun 3']);
  });
  it('200 satırlık parçalar arasında satır ve metin kaybolmaz', async () => {
    const rows = [['Ürün Adı', 'Satış Fiyatı'], ...Array.from({ length: 1234 }, (_, i) => [`Ürün ${i} <&>`, i + 0.5])];
    const progress: number[] = [];
    const { tables } = await readProductFile(rawXlsx([{ name: 'S', rows }]), { onProgress: (r) => progress.push(r) });
    expect(tables[0].rows.length).toBe(1235);
    expect(tables[0].rows[1234]).toEqual({ line: 1235, cells: ['Ürün 1233 <&>', 1233.5] });
    expect(progress.at(-1)).toBe(1);
  });
  it('okunamayan dosyada ne yapılacağını söyler', async () => {
    const read = (b: Uint8Array | string) => readProductFile(typeof b === 'string' ? strToU8(b) : b);
    await expect(read(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).rejects.toThrow(/\.xls.*Farklı kaydet/);
    const locked = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, ...[...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0])]);
    await expect(read(locked)).rejects.toThrow('parola');
    await expect(read('%PDF-1.7')).rejects.toThrow('PDF');
    await expect(read('<html><table></table></html>')).rejects.toThrow('web sayfası');
    await expect(read('Merhaba\nbu bir mektup\nsaygılar')).rejects.toThrow('ürün listesi bulunamadı');
    await expect(read('Ürün Adı;Barkod;Fiyat\n"Çay;869;10\nŞeker;870;5\nTuz;871;3')).rejects.toThrow('2. satırda kapanmamış');
    await expect(read(new Uint8Array())).rejects.toThrow('boş');
  });
  it('durdurulan okuma hata verir', async () => {
    await expect(readProductFile(rawXlsx([{ name: 'S', rows: [['Ürün Adı', 'Fiyat'], ['A', 1]] }]), { signal: { aborted: true } })).rejects.toMatchObject({ code: 'cancelled' });
  });
  it('Windows-1254, sekme ve UTF-16', async () => {
    const text = 'Ürün Adı\tGrubu\tSatış Fiyatı\nIğdır Çayı\tİçecek\t12,50';
    const le = new Uint8Array([0xff, 0xfe, ...[...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
    for (const bytes of [cp1254(text), le, strToU8(text), strToU8(`\uFEFF${text}`)]) {
      const { tables } = await readProductFile(bytes);
      expect(tables[0].rows[1].cells).toEqual(['Iğdır Çayı', 'İçecek', '12,50']);
    }
  });
  it('CSV metin zorlamaları', async () => {
    const { tables } = await readProductFile(strToU8('Ürün Adı;Barkod;Fiyat\nA;"=""0869050412345""";1\nB;\'00123;2'));
    expect(tables[0].rows.slice(1).map((r) => r.cells[1])).toEqual(['0869050412345', '00123']);
  });
});

describe('sayılar', () => {
  const amount = (cell: string | number, style = detectNumberStyle([cell])) => readAmount(cell, style).value;
  it('sayı hücresi kesin değerdir', () => {
    expect([1.25, 1000, 1.234, 12.499999999999998, 0.1 + 0.2].map((n) => amount(n))).toEqual([1_250_000, 1_000_000_000, 1_234_000, 12_500_000, 300_000]);
  });
  it('metin tutar uygulamanın geri kalanıyla aynı okunur', () => {
    for (const text of ['12,5', '12,50', '1.234,56', '1,234.56', '₺12,50', '12,50 TL', ' 1 234,50 ', '12.50', '0,75', '1.250', '1250', '1.234.567,89']) {
      expect(amount(text), text).toBe(parseMoney(text)! * 10_000);
    }
    expect(amount('abc')).toBeNull();
    expect(readAmount('-5', 'unknown').issues[0].text).toContain('eksi');
    expect(readAmount({ day: '2025-01-01', minutes: null }, 'unknown').issues[0].text).toContain('tarih');
  });
  it('iki türlü okunan yazımı sütunun geri kalanı belirler', () => {
    expect(detectNumberStyle(['12,500', '0,750'])).toBe('tr');
    expect(detectNumberStyle(['12.50', '1,234.00'])).toBe('en');
    expect(detectNumberStyle(['12.50', '12,50'])).toBe('mixed');
    expect(detectNumberStyle(['1.250', '12,500'])).toBe('unknown');
    expect(readAmount('12,500', 'tr')).toEqual({ value: 12_500_000, issues: [] });
    expect(readAmount('1,234', 'en').value).toBe(1_234_000_000);
    expect(readAmount('1,234', 'mixed').value).toBeNull();
    expect(readAmount('1.250', 'unknown')).toMatchObject({ value: 1_250_000_000, issues: [{ level: 'warning' }] });
  });
  it('miktar birime göre okunur', () => {
    for (const [text, unit] of [['1.000', 'adet'], ['1.250', 'kg'], ['1,5', 'kg'], ['12,00', 'adet'], ['1.250,5', 'kg'], ['24', 'paket']] as const) {
      expect(readQuantity(text, unit, 'unknown').value, text).toBe(parseQty(text, unit));
    }
    expect(readQuantity('1,000', 'adet', 'unknown').value).toBeNull();
    expect(readQuantity('24,000', 'adet', 'tr').value).toBe(24_000);
    expect(readQuantity(1.5, 'adet', 'unknown').issues[0].text).toContain('tam sayı');
    expect(readQuantity(7.25, 'kg', 'unknown').value).toBe(7250);
    expect(readQuantity(-3, 'adet', 'unknown').value).toBe(-3000);
    expect(readQuantity('12 AD', 'adet', 'unknown').value).toBe(12_000);
    expect(readQuantity('5 kg', 'adet', 'unknown').value).toBeNull();
  });
});

describe('KDV', () => {
  const vat = (cells: (string | number)[], percent = false) => {
    const rows = cells.map((c, i) => ({ line: i + 1, cells: [c], ...(percent ? { percent: [0] } : null) }));
    return rows.map((r) => readVat(r, 0, detectVatStyle(rows, 0)).value);
  };
  it('oran yazımları', () => {
    expect(vat([20, '%20', '20%', '% 10', 'KDV 1', '20,00', 0])).toEqual([2000, 2000, 2000, 1000, 100, 2000, 0]);
    expect(vat([0.2, 0.01, 0.1, 0.07, 20], true)).toEqual([2000, 100, 1000, 700, 2000]);
  });
  it('0,20 yazımı sütundan anlaşılır, aynı sütundaki 1 belirsizdir', () => {
    expect(vat([0.2, 0.1, 0.01, 1])).toEqual([2000, 1000, 100, null]);
  });
  it('kasa grubu numaraları oran sayılmaz', () => {
    expect(vat([1, 2, 3, 1])).toEqual([null, null, null, null]);
    expect(vat([1, 1, 1])).toEqual([100, 100, 100]);
    expect(vat([1, 8, 20])).toEqual([100, 800, 2000]);
  });
  it('okunamayan ve olağan dışı oran', () => {
    expect(vat(['muaf', 100])).toEqual([null, null]);
    expect(readVat({ line: 1, cells: [5] }, 0, 'rate').issues[0].level).toBe('warning');
  });
});

describe('birim ve barkod', () => {
  it('birim yazımları', () => {
    expect(['AD', 'Adet', 'KG.', 'GR', 'LT', 'MT', 'PKT', 'Koli', 'mL', 'KİLO', 'C62', 'DÜZİNE'].map(unitOf)).toEqual(['adet', 'adet', 'kg', 'g', 'litre', 'metre', 'paket', 'koli', 'ml', 'kg', 'adet', null]);
  });
  const codes = (...cells: (string | number)[]) => readBarcodes(cells, () => false);
  it('sayı, çoklu hücre ve çoklu sütun', () => {
    expect(codes(8690504123456).value).toEqual(['8690504123456']);
    expect(codes('8690504123456; 8690504123463\n123,456').value).toEqual(['8690504123456', '8690504123463', '123', '456']);
    expect(codes('8690504123456 8690504123463', '8690504123456/8690504123470').value).toEqual(['8690504123456', '8690504123463', '8690504123470']);
    expect(codes('869 0504 123456', 'KOD-12/3', '', 0, '0').value).toEqual(['8690504123456', 'KOD-12/3']);
    expect(codes('8690504123456.0').value).toEqual(['8690504123456']);
    expect(codes('0012345678905').value).toEqual(['012345678905']);
  });
  it('kısaltılmış ve 15 haneyi aşan sayı hatadır, tam yazılmış bilimsel gösterim çevrilir', () => {
    expect(codes('8,69E+12')).toMatchObject({ value: [], issues: [{ level: 'error' }] });
    expect(codes('8.69050412345E+12')).toMatchObject({ value: [], issues: [{ level: 'error' }] });
    expect(codes('8,690504123456E+12')).toEqual({ value: ['8690504123456'], issues: [] });
    expect(codes(12345678901234500).issues[0].text).toContain('15');
    expect(codes(12.5).issues).toHaveLength(1);
  });
  it('içinde ayraç geçen kayıtlı barkod bölünmez', () => {
    expect(readBarcodes(['A;B; 869'], (c) => c === 'A;B').value).toEqual(['A;B', '869']);
  });
});

describe('hatırlanan seçimler', () => {
  it('aynı başlıkta geri gelir, en çok beş kayıt tutulur', () => {
    const table = parseCsv('Ürün Adı;Fiyat;X\nA;1;2');
    const setup = { ...setupFor(table), purchaseVat: 'excluded' as const, units: { tnk: 'adet' } };
    setup.layout = { header: 0, mapping: { name: [0], sale: [2] } };
    let saved = rememberSetup(table, setup, []);
    expect(setupFor(parseCsv('ÜRÜN ADI;FİYAT;X\nB;3;4'), saved)).toEqual({ ...setup, remembered: true });
    for (let i = 0; i < 8; i++) saved = rememberSetup(parseCsv(`Ürün Adı;Fiyat;Y${i}\nA;1;2`), setup, saved);
    expect(saved).toHaveLength(5);
    expect(setupFor(table, saved).remembered).toBe(false);
    expect(headerSignature(['a', 'b', ''])).toBe(headerSignature(['A', 'B']));
  });
});
