import { strFromU8, unzipSync } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REPORT_TYPES } from '@/features/reports/catalog';
import { addOpeningDebt, saveCustomer } from '@/services/customers';
import { dayEndBranch, dayEndReport, posLines } from '@/features/reports/dayEnd';
import { loadReport, trendRange } from '@/features/reports/load';
import { getPosDays, unitTotals } from '@/features/reports/queries';
import { csvCell, csvText, toCsv } from '@/lib/export/csv';
import { toHtml } from '@/lib/export/pdf';
import type { ExportDoc } from '@/lib/export/types';
import { columnName, sheetNames, toXlsx } from '@/lib/export/xlsxWrite';
import { buildDayEnd, closeDay, getClosing } from '@/services/dayEnd';
import { cancelSale, createReturn, createSale, getSaleItems } from '@/services/sales';
import { createPurchase } from '@/services/purchases';
import { saveBranch, transferStock } from '@/services/branches';
import { updateSettings } from '@/services/settings';

import { addProduct, testDb } from './helpers';

const doc: ExportDoc = {
  title: 'Satış <raporu> & "özet"', businessName: 'Işık Büfe', range: '31 Aralık 2026', createdAt: new Date('2026-12-31T14:05:00+03:00').getTime(),
  timeZone: 'Europe/Istanbul (UTC+03:00)', methodNote: 'Maliyet: FIFO', notes: [], fileName: 'x',
  stats: [{ label: 'Ciro', type: 'money', value: -123456 }],
  tables: [{
    title: 'Ürünler: [1/2]',
    columns: [
      { label: 'Ürün', type: 'text' }, { label: 'Miktar', type: 'qty' }, { label: 'Tutar', type: 'money' }, { label: 'Pay', type: 'percent' }, { label: 'Gün', type: 'day' }, { label: 'Zaman', type: 'time' },
    ],
    rows: [
      ['=HYPERLINK("http://x")', 1250, 1234567, 12.5, '2026-12-31', new Date('2026-12-31T18:00:00+03:00').getTime()],
      ['Çay; "demli"\n<b>&\u0001_x000D_', 100_000, -5, null, null, null],
      ['0086900', null, 0, 0, '2026-01-01', null],
    ],
    total: ['Toplam', null, 1234562, null, null, null],
  }],
};

const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false, isArray: (n) => ['row', 'c', 'sheet', 'Relationship', 'Override', 'xf'].includes(n) });
type Cell = { '@_r': string; '@_s': string; '@_t'?: string; v?: string; f?: unknown; is?: { t: string | { '#text': string } } };
function readXlsx(bytes: Uint8Array) {
  const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([n, b]) => [n, strFromU8(b)]));
  for (const [name, xml] of Object.entries(files)) expect(XMLValidator.validate(xml), name).toBe(true);
  const rels: { '@_Id': string; '@_Target': string }[] = parser.parse(files['xl/_rels/workbook.xml.rels']).Relationships.Relationship;
  const types: { '@_PartName': string }[] = parser.parse(files['[Content_Types].xml']).Types.Override;
  for (const t of types) expect(files[t['@_PartName'].slice(1)]).toBeDefined();
  const styles: number = parser.parse(files['xl/styles.xml']).styleSheet.cellXfs.xf.length;
  const sheets = parser.parse(files['xl/workbook.xml']).workbook.sheets.sheet as { '@_name': string; '@_r:id': string }[];
  return sheets.map((s) => {
    const xml = files[`xl/${rels.find((r) => r['@_Id'] === s['@_r:id'])!['@_Target']}`];
    const cells = new Map<string, string | number>();
    for (const row of parser.parse(xml).worksheet.sheetData.row as { c?: Cell[] }[]) {
      for (const c of row.c ?? []) {
        expect(c.f).toBeUndefined();
        expect(Number(c['@_s'])).toBeLessThan(styles);
        const t = c.is?.t;
        cells.set(c['@_r'], c['@_t'] === 'inlineStr' ? (typeof t === 'object' ? t['#text'] : t!) : Number(c.v));
      }
    }
    return { name: s['@_name'], cells };
  });
}

describe('xlsx', () => {
  it('geri okununca sayı sayı, metin metin kalır', () => {
    const [summary, sheet] = readXlsx(toXlsx(doc));
    expect(summary.name).toBe('Özet');
    expect([...summary.cells.values()]).toEqual(expect.arrayContaining([
      'Satış <raporu> & "özet"', 'Işık Büfe', '31 Aralık 2026', '31.12.2026 14:05', 'Europe/Istanbul (UTC+03:00)', 'Maliyet: FIFO', -1234.56]));
    expect(sheet.name).toBe('Ürünler 1 2');
    const at = (ref: string) => sheet.cells.get(ref);
    expect([at('A2'), at('B2'), at('C2'), at('D2'), at('E2'), at('F2')]).toEqual(['=HYPERLINK("http://x")', 1.25, 12345.67, 0.125, 46387, 46387.75]);
    expect(at('A3')).toBe('Çay; "demli"\n<b>&_x005F_x000D_');
    expect(at('C3')).toBe(-0.05);
    expect(at('D3')).toBeUndefined();
    expect(at('A4')).toBe('0086900');
    expect([at('A5'), at('C5')]).toEqual(['Toplam', 12345.62]);
  });
  it('sayfa ve sütun adları', () => {
    expect(sheetNames(['Özet', 'özet', 'a'.repeat(40), 'a'.repeat(40), '///'])).toEqual(['Özet', 'özet 2', 'a'.repeat(31), `${'a'.repeat(29)} 2`, 'Sayfa']);
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'ZZ', 'AAA']);
  });
});

describe('csv', () => {
  it('BOM, ayırıcı ve Türkçe ondalık', () => {
    const text = toCsv(doc);
    expect(text.startsWith('\uFEFFRapor;')).toBe(true);
    expect(text).toContain('Dönem;31 Aralık 2026\r\nOluşturulma;31.12.2026 14:05\r\nSaat dilimi;Europe/Istanbul (UTC+03:00)\r\nHesap yöntemi;Maliyet: FIFO');
    expect(text).toContain('Ciro (₺);-1234,56');
    expect(text).toContain('"\'=HYPERLINK(""http://x"")";1,25;12345,67;12,50;31.12.2026;31.12.2026 18:00');
    expect(text).toContain('"Çay; ""demli""\n<b>&_x000D_";100;-0,05;;;');
  });
  it.each(['=1+1', '+90 555', '-A', '@SUM(A1)', '\t=1', '  =1', '\r=1', '＝1'])('formül engellenir: %j', (t) => expect(csvText(t).replace(/^"/, '')[0]).toBe("'"));
  it('sayılar', () => {
    expect([csvCell('money', -5), csvCell('money', 0), csvCell('qty', -1250), csvCell('qty', 0), csvCell('qty', 10_000), csvCell('qty', 5), csvCell('int', 1200), csvCell('text', 'a-b')])
      .toEqual(['-0,05', '0,00', '-1,25', '0', '10', '0,005', '1200', 'a-b']);
  });
});

it('pdf HTML içeriği kaçırılır', () => {
  const html = toHtml(doc);
  expect(html).toContain('Satış &lt;raporu&gt; &amp; &quot;özet&quot;');
  expect(html).toContain('&lt;b&gt;&amp;');
  expect(html).not.toContain('<b>');
  for (const text of ['31 Aralık 2026', '31.12.2026 14:05', 'Europe/Istanbul', 'Maliyet: FIFO', '12.345,67']) expect(html).toContain(text);
});

describe('raporlar', () => {
  const day = '2026-12-31';
  const range = { from: day, to: day };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T12:00:00+03:00') }); });
  afterEach(() => { vi.useRealTimers(); });

  async function seed() {
    const db = await testDb();
    const a = await addProduct(db, { barcodes: ['8690000000012'] });
    const b = await addProduct(db, { name: 'Peynir', unit: 'kg', purchasePrice: 20_000, salePrice: 30_000 });
    await addProduct(db, { name: 'Satılmayan' });
    await createPurchase(db, { items: [{ productId: a, quantity: 50_000, unitPrice: 2000 }, { productId: b, quantity: 10_000, unitPrice: 20_000 }], paymentMethod: 'cash', paidAmount: 1000 });
    const sale = await createSale(db, { items: [{ productId: a, quantity: 3000, unitPrice: 3000 }, { productId: b, quantity: 500, unitPrice: 30_000 }], payments: [{ method: 'cash', amount: 9000 }, { method: 'credit_card', amount: 15_000 }] });
    await createReturn(db, { saleId: sale, items: [{ saleItemId: (await getSaleItems(db, sale))[0].id, quantity: 1000, restockable: false }], refundMethod: 'cash', reason: 'Hasarlı' });
    await cancelSale(db, await createSale(db, { items: [{ productId: a, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 3000 }] }), 'Yanlış');
    await createPurchase(db, { items: [{ productId: b, quantity: 2000, unitPrice: 20_000, expiryDate: '2026-12-30', batchNumber: 'P1' }], paymentMethod: 'cash', paidAmount: 0 });
    const depot = await saveBranch(db, { name: 'Arka depo', kind: 'warehouse' });
    await transferStock(db, { fromBranchId: 1, toBranchId: depot, items: [{ productId: a, quantity: 5000 }] });
    await addOpeningDebt(db, { customerId: await saveCustomer(db, { name: 'Ayşe Hanım' }), amount: 4250 });
    return { db, a, b, depot };
  }

  it.each(['included', 'excluded'] as const)('bütün türler yüklenir, üç biçimde de yazılır; alt toplam satırlarla tutar (KDV %s)', async (profitVat) => {
    const { db } = await seed();
    await updateSettings(db, { profitVat });
    for (const type of REPORT_TYPES) {
      for (const order of ['revenue', 'best', 'worst'] as const) {
        const { doc: d, empty } = await loadReport(db, type, range, order);
        expect(empty, type).toBeUndefined();
        expect(readXlsx(toXlsx(d)).length).toBe(d.tables.length + 1);
        expect(toCsv(d)).toContain(d.title);
        expect(toHtml(d)).toContain('Europe/Istanbul');
        for (const t of d.tables) {
          // Toplama katılmayan satırlar varsa tablo bunu notunda söyler.
          const partial = t.note?.includes('dahil değildir');
          expect(t.rows.every((r) => r.length === t.columns.length)).toBe(true);
          t.columns.forEach((c, i) => {
            if (!partial && c.type === 'money' && t.total?.[i] != null) expect(t.rows.reduce((s, r) => s + Number(r[i]), 0), `${type}/${t.title}/${c.label}`).toBe(t.total[i]);
          });
        }
      }
    }
  });
  it('şube seçilince her tablo o şubeyi gösterir ve dışa aktarımda şube adı yazar', async () => {
    const { db, a, depot } = await seed();
    const load = (type: (typeof REPORT_TYPES)[number], branchId?: number) => loadReport(db, type, { ...range, branchId }, 'revenue');
    const main = await load('stock', 1);
    const other = await load('stock', depot);
    const stat = (r: typeof main, label: string) => r.doc.stats.find((s) => s.label === label)!.value as number;
    // Depo: 5 çikolata × ₺20; Merkez: (47 − 5) × ₺20 + 11,5 kg × ₺200 (tekrar satılamayan iade stoğa dönmez)
    expect([stat(main, 'Stokun maliyet değeri'), stat(other, 'Stokun maliyet değeri')]).toEqual([84_000 + 230_000, 10_000]);
    expect(other.doc.tables[1].rows.map((r) => [r[0], r[3]])).toEqual([['Çikolata', 5000]]);
    expect((await load('daily', depot)).empty).toBeDefined();
    expect((await load('purchases', depot)).empty).toBeDefined();
    expect((await load('returns', depot)).empty).toBeDefined();
    expect(toCsv(other.doc)).toContain('Şube;Arka depo');
    expect(toHtml((await load('daily')).doc)).toContain('Tüm şubeler');
    expect(other.doc.fileName).toBe('stok-raporu-arka-depo-2026-12-31');
    await createSale(db, { branchId: depot, items: [{ productId: a, quantity: 2000, unitPrice: 3000 }], payments: [{ method: 'credit_card', amount: 6000 }] });
    const compared = await load('branches');
    // Merkez: 24.000 satış − 3.000 iade; kâr 21.000 − 16.000 maliyet. Depo: 6.000 − 4.000
    expect(compared.doc.tables[0].rows.map((r) => [r[0], r[1], r[2], r[4], r[5]])).toEqual([['Merkez', 21_000, 5000, 2, 314_000], ['Arka depo', 6000, 2000, 1, 6000]]);
    const days = await load('pos');
    expect(new Set(days.doc.tables[0].view.map((v) => v.key)).size).toBe(2);
    expect(days.doc.tables[0].view.map((v) => v.href)).toEqual([`/pos/${day}?branch=1`, `/pos/${day}?branch=${depot}`]);
  });
  it('tek şubede rapor şubeden söz etmez', async () => {
    const db = await testDb();
    expect((await loadReport(db, 'daily', range, 'revenue')).doc.branch).toBeUndefined();
  });
  it('SKT raporu: risk altındaki maliyet duruma göre', async () => {
    const { db } = await seed();
    const { doc: d } = await loadReport(db, 'expiry', range, 'revenue');
    expect(d.tables.map((t) => [t.title, t.total?.at(-1)])).toEqual([['Tarihi geçti', 40_000]]);
    expect(d.stats[0].value).toBe(40_000);
  });
  it('gün sonu: yalnız raporu olan şubeler karşılaştırılır; şube arşivde yazar', async () => {
    const { db, a, depot } = await seed();
    await createSale(db, { branchId: depot, items: [{ productId: a, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'credit_card', amount: 3000 }] });
    const pos = (branch: number, amount: number, type: string) => db.run(
      "INSERT INTO pos_reports (report_day, branch_id, report_type, source, total_amount, card_amount, created_at) VALUES (?, ?, ?, 'manual', ?, ?, 1)", [day, branch, type, amount, amount]);
    await pos(depot, 3500, 'pos');
    expect(posLines(await buildDayEnd(db, day))).toEqual([{ key: 'card', label: 'Kart', app: 3000, pos: 3500, difference: 500 }]);
    await pos(1, 21_000, 'register');
    // Merkez kasa raporu bütün tahsilatı (24.000 − 3.000 nakit iade) kapsar
    const lines = posLines(await buildDayEnd(db, day));
    expect(lines.map((l) => [l.app, l.pos, l.difference])).toEqual([[21_000, 21_000, 0], [3000, 3500, 500], [24_000, 24_500, 500]]);
    const closing = (await getClosing(db, await closeDay(db, day, undefined, depot)))!;
    expect([dayEndBranch(closing.data, true), dayEndBranch({}, true), dayEndBranch({}, false)]).toEqual(['Arka depo', 'Tüm şubeler', undefined]);
  });
  it('boş veritabanında bütün türler boş durum verir', async () => {
    const db = await testDb();
    for (const type of REPORT_TYPES) expect((await loadReport(db, type, range, 'revenue')).empty, type).toBeDefined();
  });
  it('en az satılanlar hiç satılmayanı da içerir; dönem başlığı aralıktan gelir', async () => {
    const { db } = await seed();
    expect((await loadReport(db, 'products', range, 'worst')).doc.tables[0].rows[0][0]).toBe('Satılmayan');
    expect((await loadReport(db, 'daily', { from: '2026-12-01', to: day }, 'revenue')).doc.title).toBe('Aylık satış raporu');
    expect((await loadReport(db, 'daily', { from: '2026-12-05', to: day }, 'revenue')).doc.title).toBe('Satış raporu');
  });
  it('POS günü: yalnız kart raporu nakitle karşılaştırılmaz', async () => {
    const { db } = await seed();
    expect(await getPosDays(db, range)).toMatchObject([{ day, app: 15_000, pos: null, difference: null }]);
    await db.run("INSERT INTO pos_reports (report_day, report_type, source, total_amount, card_amount, created_at) VALUES (?, 'pos', 'manual', 15500, 15500, 1)", [day]);
    expect(await getPosDays(db, range)).toMatchObject([{ app: 15_000, pos: 15_500, difference: 500 }]);
    expect(posLines(await buildDayEnd(db, day))).toEqual([{ key: 'card', label: 'Kart', app: 15_000, pos: 15_500, difference: 500 }]);
  });
  it('arşiv, sonradan yapılan satıştan etkilenmez', async () => {
    const { db, a } = await seed();
    const id = await closeDay(db, day, 'not');
    const closing = (await getClosing(db, id))!;
    const make = async () => dayEndReport((await getClosing(db, id))!.data, { businessName: '', closing, createdAt: closing.created_at });
    const before = await make();
    await createSale(db, { items: [{ productId: a, quantity: 1000, unitPrice: 3000 }], payments: [{ method: 'cash', amount: 3000 }] });
    expect(await make()).toEqual(before);
    expect(before.doc.notes).toEqual(['Arşiv kaydı, revizyon 1.', 'Gün bitmeden alındı; 31.12.2026 12:00 sonrasındaki kayıtları içermez.', 'not']);
    expect(before.doc.range).toContain('31.12.2026 00:00 – 01.01.2027 00:00');
  });
  it('yardımcılar', () => {
    expect(unitTotals([{ unit: 'adet', quantity: 2000 }, { unit: 'kg', quantity: 1250 }, { unit: 'adet', quantity: 1000 }, { unit: 'koli', quantity: 0 }])).toBe('3 adet · 1,25 kg');
    expect(unitTotals([])).toBe('0');
    expect(trendRange('month', '2026-12-31').from).toBe('2026-01-01');
    expect(trendRange('month', '2026-03-31').from).toBe('2025-04-01');
  });
});
