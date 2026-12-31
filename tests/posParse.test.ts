import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import {
  bestTable, decodeText, detectLayout, guessMapping, guessType, parseAmount, parseCsv, parseDate, parseMethod, parseRows, parseTime, readTables, withFingerprints,
  type ReportType,
} from '@/features/pos/parse';
import { fromSerial, type Table } from '@/lib/xlsxRead';

const run = (table: Table, type: ReportType = 'register', fallbackDay?: string) =>
  parseRows(table, detectLayout(table), { type, fallbackDay, today: '2026-12-31' });

describe('metin çözme', () => {
  const text = 'Tarih;İşlem No;Ödeme Şekli;Tutarı ğüşıöçĞÜŞİÖÇ';
  it('UTF-8, BOM, UTF-16 ve windows-1254', () => {
    expect(decodeText(strToU8(text))).toBe(text);
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8(text)]))).toBe(text);
    const le = [...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]);
    expect(decodeText(new Uint8Array([0xff, 0xfe, ...le]))).toBe(text);
    expect(decodeText(new Uint8Array(le))).toBe(text);
    const be = [...text].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]);
    expect(decodeText(new Uint8Array([0xfe, 0xff, ...be]))).toBe(text);
    const map: Record<string, number> = { İ: 0xdd, Ş: 0xde, ş: 0xfe, ğ: 0xf0, Ğ: 0xd0, ı: 0xfd };
    expect(decodeText(new Uint8Array([...text].map((c) => map[c] ?? c.charCodeAt(0))))).toBe(text);
  });
});

describe('CSV', () => {
  it('ayraç: noktalı virgül, virgül, sekme ve sep= satırı', () => {
    expect(parseCsv('Tarih;Tutar\n1;12,50\n2;13,75').rows[1].cells).toEqual(['1', '12,50']);
    expect(parseCsv('date,amount\n1,12.50').rows[1].cells).toEqual(['1', '12.50']);
    expect(parseCsv('date\tamount\n1\t12,50').rows[1].cells).toEqual(['1', '12,50']);
    expect(parseCsv('sep=|\r\na|b\r\n1|2').rows.map((r) => [r.line, ...r.cells])).toEqual([[2, 'a', 'b'], [3, '1', '2']]);
  });
  it('tırnak, tırnak içinde satır sonu, boş satır ve satır numarası', () => {
    const { rows } = parseCsv('a;b\r\n"x;""y""\nz";1\r\n\r\nson;2');
    expect(rows[1]).toEqual({ line: 2, cells: ['x;"y"\nz', '1'] });
    expect(rows[2]).toEqual({ line: 5, cells: ['son', '2'] });
  });
});

describe('değerler', () => {
  it('tutar', () => {
    const cases: [string | number, number | null][] = [
      ['1.234,56', 123456], ['1,234.56', 123456], ['₺12,5', 1250], ['12.50 TL', 1250], ['-45,00', -4500], ['45,00-', -4500], ['(45,00)', -4500],
      ['\u221245,00', -4500], ['1.234', 123400], ['1,234', 123400], [19.99, 1999], [-5, -500], ['abc', null], ['10 USD', null], ['', null], [1.234, null],
    ];
    for (const [input, expected] of cases) expect(parseAmount(input), String(input)).toBe(expected);
  });
  it('tarih', () => {
    const day = (text: string | number, order?: 'dmy' | 'mdy') => parseDate(text, order);
    expect(day('31.12.2026')).toEqual({ day: '2026-12-31', minutes: null });
    expect(day('1/2/26')).toEqual({ day: '2026-02-01', minutes: null });
    expect(day('12/31/2026', 'mdy')).toEqual({ day: '2026-12-31', minutes: null });
    expect(day('2026-12-31 00:05:10')).toEqual({ day: '2026-12-31', minutes: 5 });
    expect(day('2026-12-31T14:30')).toEqual({ day: '2026-12-31', minutes: 870 });
    // Testler Europe/Istanbul'da çalışır: UTC gün sınırını aşar
    expect(day('2026-12-30T22:30:00Z')).toEqual({ day: '2026-12-31', minutes: 90 });
    expect(day('20261231')).toEqual({ day: '2026-12-31', minutes: null });
    expect(day('5 Ağustos 2026')).toEqual({ day: '2026-08-05', minutes: null });
    expect(day('46387')).toEqual({ day: '2026-12-31', minutes: null });
    expect(day(46387.5)).toEqual({ day: '2026-12-31', minutes: 720 });
    expect(day('31.02.2026')).toBeNull();
    expect(day('dün')).toBeNull();
  });
  it('saat', () => {
    expect(['14:05', '14.05.33', '1405', '905', '2:05 PM', '12:10 AM', '00:00', '24:10', 'x'].map(parseTime)).toEqual([845, 845, 845, 545, 845, 10, 0, null, null]);
    expect(parseTime(0.5)).toBe(720);
  });
  it('1904 tarih sistemi', () => {
    expect(fromSerial(46387 - 1462, true).day).toBe('2026-12-31');
  });
  it('ödeme tipi', () => {
    expect(['Nakit', 'Kredi Kartı', 'BANKA KARTI', 'Visa', 'Yemek Kartı', 'Havale/EFT', 'Banka transferi', 'Diğer', 'XYZ', 'Peşin'].map(parseMethod))
      .toEqual(['cash', 'card', 'card', 'card', 'other', 'other', 'other', 'other', null, null]);
  });
});

describe('sütun eşleme ve satırlar', () => {
  it('Türkçe ve İngilizce başlıklar', () => {
    expect(guessMapping(['İşlem Tarihi', 'İşlem Saati', 'Fiş No', 'İşlem Tipi', 'Ödeme Şekli', 'Komisyon Tutarı', 'İşlem Tutarı', 'Durum']))
      .toEqual({ date: 0, time: 1, number: 2, kind: 3, method: 4, amount: 6, status: 7 });
    expect(guessMapping(['Date', 'Time', 'Transaction ID', 'Type', 'Payment Method', 'Amount']))
      .toEqual({ date: 0, time: 1, number: 2, kind: 3, method: 4, amount: 5, status: null });
    expect(guessMapping(['Tarih/Saat', 'Slip No', 'Onay Kodu', 'Tutar (TL)'])).toMatchObject({ date: 0, number: 2, amount: 3 });
  });
  const table = parseCsv([
    'Örnek Banka POS Raporu;;;;;',
    'İşyeri No;123;;;;',
    'Tarih;Saat;Slip No;İşlem Tipi;Ödeme Tipi;Tutar',
    '30.12.2026;10:05;0001;Satış;Kredi Kartı;100,00',
    '30.12.2026;11:00;0002;İade;Kredi Kartı;25,00',
    '30.12.2026;11:05;0003;İade iptali;Kredi Kartı;25,00',
    '31.12.2026;09:00;0004;Satış;Nakit;40,00',
    '31.12.2026;09:10;0005;Satış;Kredi Kartı;bozuk',
    '31.13.2026;09:10;0006;Satış;Kredi Kartı;10,00',
    ';;;;TOPLAM;140,00',
  ].join('\n'));
  it('üstteki rapor bilgisini atlar, iadeyi eksi yazar, reddedilenleri nedeniyle bildirir', () => {
    const { rows, skipped } = run(table);
    expect(rows.map((r) => [r.line, r.day, r.minutes, r.number, r.amount, r.group])).toEqual([
      [4, '2026-12-30', 605, '0001', 10000, 'card'], [5, '2026-12-30', 660, '0002', -2500, 'card'], [6, '2026-12-30', 665, '0003', 2500, 'card'], [7, '2026-12-31', 540, '0004', 4000, 'cash'],
    ]);
    expect(skipped.map((s) => [s.line, s.kind, s.reason])).toEqual([[8, 'error', 'Tutar okunamadı'], [9, 'error', 'Tarih okunamadı'], [10, 'total', 'Toplam satırı']]);
    // Her veri satırı ya aktarılır ya da nedeniyle listelenir
    expect(rows.length + skipped.length).toBe(table.rows.length - 3);
  });
  it('kart raporu seçilince nakit satırı görünür biçimde dışarıda kalır', () => {
    expect(guessType(table, detectLayout(table))).toBe('register');
    expect(run(table, 'pos').skipped.filter((s) => s.kind === 'excluded').map((s) => s.line)).toEqual([7]);
  });
  it('durum sütunundaki iptal ve ret satırları aktarılmaz', () => {
    const { rows, skipped } = run(parseCsv('Tarih;Tutar;Durum\n30.12.2026;10;Onaylandı\n30.12.2026;20;İptal\n30.12.2026;30;Reddedildi'));
    expect(rows.map((r) => r.amount)).toEqual([1000]);
    expect(skipped.map((s) => s.reason)).toEqual(['Dosyada iptal edilmiş', 'Dosyada başarısız işlem']);
  });
  it('gelecek tarih, sıfır tutar ve tarihsiz dosya', () => {
    expect(run(parseCsv('Tarih;Tutar\n01.01.2027;10\n30.12.2026;0')).skipped.map((s) => s.reason)).toEqual(['Tarih gelecekte', 'Tutar sıfır']);
    expect(run(parseCsv('Slip No;Tutar\n1;10'), 'pos', '2026-12-30').rows[0].day).toBe('2026-12-30');
    expect(run(parseCsv('Slip No;Tutar\n1;10'), 'pos').skipped[0].reason).toBe('Tarih boş');
  });
  it('tarihli toplam satırı atlanır, "Total Gaz" açıklaması atlanmaz', () => {
    const { rows, skipped } = run(parseCsv('Tarih;Açıklama;Tutar\n30.12.2026;Total Gaz;10\n30.12.2026;Genel Toplam;10'));
    expect([rows.length, skipped.length]).toEqual([1, 1]);
  });
  it('bütün saatler 00:00 ise saat bilgisi yok sayılır', () => {
    expect(run(parseCsv('Tarih;Tutar\n30.12.2026 00:00;10\n30.12.2026 00:00;20')).rows.map((r) => r.minutes)).toEqual([null, null]);
    expect(run(parseCsv('Tarih;Tutar\n30.12.2026 00:00;10\n30.12.2026 00:04;20')).rows.map((r) => r.minutes)).toEqual([0, 4]);
  });
  it('ay/gün sıralı dosya', () => {
    expect(run(parseCsv('Date,Amount\n12/05/2026,10\n12/30/2026,20')).rows.map((r) => r.day)).toEqual(['2026-12-05', '2026-12-30']);
  });
  it('dosyadaki özdeş satırlar ayrı parmak izi alır', () => {
    const { rows } = run(parseCsv('Tarih;Tutar\n30.12.2026;10\n30.12.2026;10'));
    expect(withFingerprints(rows).map((r) => r.occurrence)).toEqual([1, 2]);
  });
});

function xlsx(sheets: { name: string; xml: string; state?: string }[], extra: { shared?: string; date1904?: boolean; numFmt?: string } = {}): Uint8Array {
  return zipSync(Object.fromEntries(Object.entries({
    'xl/workbook.xml': `<workbook xmlns:r="r">${extra.date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"${s.state ? ` state="${s.state}"` : ''}/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': `<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${extra.numFmt ?? 'dd\\.mm\\.yyyy'}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="20"/><xf numFmtId="4"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst>${extra.shared ?? ''}</sst>`,
    ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${s.xml}</sheetData></worksheet>`])),
  }).map(([k, v]) => [k, strToU8(v)])));
}

describe('xlsx', () => {
  const shared = '<si><t>Tarih</t></si><si><r><t>İşlem </t></r><r><t xml:space="preserve">No</t></r></si><si><t>Tutar</t></si><si><t>A &amp; B</t></si>';
  const data = `<row r="3"><c r="A3" t="s"><v>0</v></c><c r="B3" t="inlineStr"><is><t>Saat</t></is></c><c r="C3" t="s"><v>1</v></c><c r="E3" t="s"><v>2</v></c></row>
    <row r="4"><c r="A4" s="1"><v>46386</v></c><c r="B4" s="2"><v>0.4201388888888889</v></c><c r="C4"><v>12345</v></c><c r="E4" s="3"><v>19.99</v></c></row>
    <row r="6"><c r="A6" s="1"><v>46387</v></c><c r="C6" t="s"><v>3</v></c><c r="E6" t="str"><f>1+1</f><v>1.250,00</v></c></row>`;
  it('ortak metin, satır içi metin, tarih/saat biçimi, atlanan sütun ve satır', () => {
    const { tables, source } = readTables(xlsx([{ name: 'Veri', xml: data }], { shared }));
    expect(source).toBe('xlsx');
    expect(tables[0].rows[0]).toEqual({ line: 3, cells: ['Tarih', 'Saat', 'İşlem No', '', 'Tutar'] });
    expect(run(tables[0]).rows.map((r) => [r.line, r.day, r.minutes, r.number, r.amount])).toEqual([
      [4, '2026-12-30', 605, '12345', 1999], [6, '2026-12-31', null, 'A & B', 125000],
    ]);
  });
  it('gizli sayfayı atlar, işlem sayfasını seçer', () => {
    const { tables } = readTables(xlsx([{ name: 'Gizli', xml: data, state: 'hidden' }, { name: 'Özet', xml: '<row><c t="inlineStr"><is><t>Rapor</t></is></c></row>' }, { name: 'İşlemler', xml: data }], { shared }));
    expect(tables.map((t) => t.name)).toEqual(['Özet', 'İşlemler']);
    expect(bestTable(tables)).toBe(1);
  });
  it('1904 sistemi ve tarih olmayan özel biçim', () => {
    const row = '<row><c s="1"><v>44924</v></c></row>';
    expect(readTables(xlsx([{ name: 'S', xml: row }], { date1904: true })).tables[0].rows[0].cells[0]).toEqual({ day: '2026-12-30', minutes: null });
    expect(readTables(xlsx([{ name: 'S', xml: row }], { numFmt: '#,##0 &quot;adet&quot;;[Red]-0' })).tables[0].rows[0].cells[0]).toBe(44924);
  });
  it('okunamayan dosyalar anlaşılır hata verir', () => {
    expect(() => readTables(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toThrow('.xls');
    expect(() => readTables(strToU8('%PDF-1.7'))).toThrow('PDF');
    expect(() => readTables(new Uint8Array([0x50, 0x4b, 3, 4, 1]))).toThrow('açılamadı');
    expect(() => readTables(zipSync({ 'a.txt': strToU8('x') }))).toThrow('çalışma kitabı değil');
    expect(() => readTables(new Uint8Array())).toThrow('boş');
    const bomb = zipSync({ 'xl/workbook.xml': strToU8('<a/>'), 'xl/worksheets/sheet1.xml': new Uint8Array(41 * 1024 * 1024) });
    expect(() => readTables(bomb)).toThrow('çok büyük');
  });
});
