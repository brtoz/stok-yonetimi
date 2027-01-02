import { checkDigitValid, normalizeBarcode } from '@/lib/barcode';
import { formatDayShort, parseDayText, type Day } from '@/lib/dates';
import { stripControl } from '@/lib/export/types';
import { formatMoney, formatQty, parseQty, QTY } from '@/lib/numbers';
import { cellText, detectDateOrder, parseDate, type DateOrder } from '@/lib/tableFile';
import { searchKey } from '@/lib/text';
import type { Cell, Table, TableRow } from '@/lib/xlsxRead';
import { isFractional, type Unit } from '@/services/domain';

import { columnOf, IMPORT_LABELS, type ImportField, type Mapping } from './fields';

export type IssueLevel = 'error' | 'warning' | 'info';
export interface Issue { field: ImportField | null; level: IssueLevel; text: string }

/* ---------- Metin ---------- */

/** Web'den yapıştırılan metinde kalan, ekranda görünmeyen karakterler; barkodu ve adı sessizce farklı yapar. */
const visible = (text: string) => text.replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '');
/** Tek satırlık alan: bölünmez boşluk, satır sonu ve ayrışık Türkçe harfler düzelir. */
export const cleanLine = (text: string): string => stripControl(visible(text).normalize('NFC')).replace(/[\s\u00a0]+/g, ' ').trim();
export const cleanText = (text: string): string => stripControl(visible(text).normalize('NFC')).replace(/\r\n?/g, '\n').trim();
const EXCEL_ERROR = /^#(N\/A|YOK|REF!|BAŞV!|DEĞER!|VALUE!|DIV\/0!|SAYI\/0!|NAME\?|AD\?|NUM!|SAYI!|NULL!|BOŞ!|SPILL!|CALC!|TAŞMA!)$/i;
/** Programların boş bıraktığı yere yazdıkları */
const isBlank = (text: string) => /^([-–—_.]*|null)$/i.test(text);
export const readText = (cell: Cell | undefined): string => {
  const text = (typeof cell === 'object' && cell.day && cell.minutes === null ? formatDayShort(cell.day) : visible(cellText(cell)).replace(/\u00a0/g, ' ')).trim();
  return isBlank(text) ? '' : text;
};

/** Hücrenin Excel'de göründüğü gibi yazımı: 89,9 · %20 · 31.12.2027 */
export function shownCell(row: TableRow, column: number): string {
  const cell = row.cells[column];
  if (typeof cell !== 'number') return typeof cell === 'object' && cell.day && cell.minutes === null ? formatDayShort(cell.day) : cleanLine(cellText(cell));
  const text = (value: number) => String(Number(value.toPrecision(13))).replace('.', ',');
  // 15 haneli barkod yuvarlanmaz
  return row.percent?.includes(column) ? `%${text(cell <= 1 ? cell * 100 : cell)}` : Number.isInteger(cell) ? String(cell) : text(cell);
}

/* ---------- Sayılar: milyonda bir ölçekli tam sayı ---------- */

export const MICRO = 1_000_000;
const LIMIT = 1e9;
const toMicro = (value: number): number => Math.round(Number(value.toPrecision(13)) * MICRO);
/** Dosyadaki değer hedef ölçeğe (kuruş: 100, miktar: 1000) yuvarlanır; `exact` gerçekten basamak atılıp atılmadığıdır. */
export function scale(micro: number, per: number): { value: number; exact: boolean } {
  const step = MICRO / per;
  const value = Math.sign(micro) * Math.round(Math.abs(micro) / step) || 0;
  return { value, exact: Math.abs(value * step - micro) <= 1 };
}

/**
 * Sütundaki metin sayıların yazımı. "1,234" ya da "1.234" tek başına iki türlü okunur;
 * aynı sütundaki kesin örnekler (12,50 · 1.234,50 · 12.50) hangisi olduğunu gösterir.
 */
export type NumberStyle = 'tr' | 'en' | 'mixed' | 'unknown';
/** Boşluk yalnızca binlik ayracıysa kalkar; "12 50" ya da alt alta iki sayı tek sayıya dönüşmez. */
const amountText = (text: string) => text.replace(/₺|TL|TRY/gi, ' ').replace(/[\u2212\u2013]/g, '-').trim()
  .replace(/(?<![\d.,])\d{1,3}(?:[^\S\r\n]\d{3})+(?!\d)/, (m) => m.replace(/\s/g, '')).replace(/^([+-])\s+|\s+(-)$/g, '$1$2');
const numeric = (text: string) => amountText(text).replace(/^[+-]|-$/g, '');
export function detectNumberStyle(cells: (Cell | undefined)[]): NumberStyle {
  let tr = false;
  let en = false;
  for (const cell of cells) {
    if (typeof cell !== 'string') continue;
    const text = numeric(cell);
    if (!/^\d[\d.,]*$/.test(text)) continue;
    if (/^(\d+|\d{1,3}(\.\d{3})+),(\d{1,2}|\d{4,})$|^(0|\d{4,}|\d{1,3}(\.\d{3})+),\d+$/.test(text)) tr = true;
    if (/^(\d+|\d{1,3}(,\d{3})+)\.(\d{1,2}|\d{4,})$|^(0|\d{4,}|\d{1,3}(,\d{3})+)\.\d+$/.test(text)) en = true;
  }
  return tr && en ? 'mixed' : tr ? 'tr' : en ? 'en' : 'unknown';
}

type NumberResult = { micro: number; /** İki türlü okunabilen yazım */ unsure?: boolean } | 'ambiguous' | null;
/** `lone`: "1.250" yazımında noktanın anlamı; tutarda binlik, kesirli birimde ondalıktır. */
function readDecimal(input: string, style: NumberStyle, lone: 'thousands' | 'decimal', strict: boolean): NumberResult {
  let text = numeric(input);
  const negative = /^-|-$|^\(.+\)$/.test(amountText(input));
  text = text.replace(/^\((.+)\)$/, '$1').trim();
  let unsure = false;
  const comma = text.includes(',');
  const dot = text.includes('.');
  if (comma && dot) {
    if (/^\d{1,3}(\.\d{3})+,\d*$/.test(text)) text = text.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(,\d{3})+\.\d*$/.test(text)) text = text.replace(/,/g, '');
    else return null;
  } else if (/^\d{1,3}([.,]\d{3}){2,}$/.test(text)) {
    text = text.replace(/[.,]/g, '');
  } else if (/^[1-9]\d{0,2},\d{3}$/.test(text)) {
    if (style === 'mixed' || (style === 'unknown' && strict)) return 'ambiguous';
    unsure = style !== 'tr';
    text = text.replace(',', style === 'en' ? '' : '.');
  } else if (/^[1-9]\d{0,2}\.\d{3}$/.test(text)) {
    if (style === 'mixed' && lone === 'thousands' && !strict) return 'ambiguous';
    if (style === 'en' && strict && lone === 'thousands') return 'ambiguous';
    unsure = style !== 'tr' || lone === 'decimal';
    if (style !== 'en' && lone === 'thousands') text = text.replace('.', '');
  } else text = text.replace(',', '.');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const value = Number(text);
  return { micro: negative ? -toMicro(value) || 0 : toMicro(value), unsure };
}

type Read<T> = { value: T | null; issues: Omit<Issue, 'field'>[] };
const none = { value: null, issues: [] };
const fail = (text: string): { value: null; issues: Omit<Issue, 'field'>[] } => ({ value: null, issues: [{ level: 'error', text }] });
const shown = (text: string) => `“${text.length > 40 ? `${text.slice(0, 40)}…` : text}”`;
const dateLike = (cell: Cell | undefined) => typeof cell === 'object';
const plain = (micro: number) => String(micro / MICRO).replace('.', ',');

/** Tutar, milyonda bir TL olarak; KDV eklendikten sonra kuruşa yuvarlanır. */
export function readAmount(cell: Cell | undefined, style: NumberStyle): Read<number> {
  if (dateLike(cell)) return fail(`hücrede sayı yerine tarih var (${readText(cell)}). Excel sayıyı tarihe çevirmiş olabilir, hücreyi düzeltin`);
  const text = readText(cell);
  if (!text) return none;
  const read = typeof cell === 'number' ? { micro: toMicro(cell) } : readDecimal(text, style, 'thousands', false);
  if (read === 'ambiguous') return fail(`${shown(text)} iki türlü okunabiliyor. Kuruşu da yazın, ör. 1234,00`);
  if (!read) return fail(`${shown(text)} tutar olarak okunamadı`);
  if (read.micro < 0) return fail('eksi olamaz');
  if (read.micro > LIMIT * MICRO) return fail(`${shown(text)} çok büyük`);
  const { value } = scale(read.micro, 100);
  return { value: read.micro, issues: read.unsure ? [{ level: 'warning', text: `${shown(text)} ${formatMoney(value)} olarak okundu` }] : [] };
}

/** Binde bir ölçekli miktar; işaret korunur. */
export function readQuantity(cell: Cell | undefined, unit: Unit, style: NumberStyle): Read<number> {
  if (dateLike(cell)) return fail(`hücrede sayı yerine tarih var (${readText(cell)})`);
  let text = readText(cell);
  if (!text) return none;
  const suffix = /^(.*\d)\s*([a-zçğıöşü]+\.?)$/i.exec(text);
  if (suffix && unitOf(suffix[2]) === unit) text = suffix[1];
  const whole = !isFractional(unit);
  let read: NumberResult;
  if (typeof cell === 'number') read = { micro: toMicro(cell) };
  else {
    read = readDecimal(text, style, whole ? 'thousands' : 'decimal', whole);
    // Birime göre okuma kuralı uygulamanın geri kalanıyla aynıdır; sütundaki kesin örnekler yoksa o geçerlidir.
    const common = style === 'unknown' && read !== null ? parseQty(text, unit) : null;
    if (common !== null) read = { micro: common * (MICRO / QTY), unsure: read !== null && read !== 'ambiguous' && read.unsure };
  }
  if (read === 'ambiguous') return fail(`${shown(text)} iki türlü okunabiliyor. Ayraç kullanmadan yazın, ör. 1234`);
  if (!read) return fail(`${shown(text)} miktar olarak okunamadı`);
  if (Math.abs(read.micro) > LIMIT * MICRO) return fail(`${shown(text)} çok büyük`);
  const { value, exact } = scale(read.micro, QTY);
  if (whole && (value % QTY !== 0 || !exact)) return fail(`${shown(text)} olamaz, ${unit} biriminde tam sayı gerekir`);
  const issues: Omit<Issue, 'field'>[] = [];
  if (!exact) issues.push({ level: 'info', text: `${plain(read.micro)} yerine ${formatQty(value, unit)} yazılacak` });
  else if (read.unsure) issues.push({ level: 'warning', text: `${shown(text)} ${formatQty(value, unit)} olarak okundu` });
  return { value, issues };
}

/* ---------- KDV ---------- */

/** Türkiye'de kullanılan ve yakın zamana kadar kullanılmış oranlar */
const KNOWN_RATES = [0, 1, 8, 10, 18, 20];
/** rate: 20 yazımı · fraction: 0,2 yazımı · code: oran değil, kasa kısım/KDV grup numarası */
export type VatStyle = 'rate' | 'fraction' | 'code';
const vatNumber = (cell: Cell | undefined): { value: number; percent: boolean } | null => {
  if (typeof cell === 'number') return { value: toMicro(cell) / MICRO, percent: false };
  if (typeof cell !== 'string') return null;
  const text = cell.replace(/kdv|oran[ıi]?|:/gi, '').replace(/[\s\u00a0]/g, '');
  const m = /^(%?)(\d{1,3}(?:[.,]\d{1,4})?)(%?)$/.exec(text);
  return m && !(m[1] && m[3]) ? { value: Number(m[2].replace(',', '.')), percent: !!(m[1] || m[3]) } : null;
};
export function detectVatStyle(rows: TableRow[], column: number | undefined): VatStyle {
  if (column === undefined) return 'rate';
  const values = rows.flatMap((r) => {
    const read = r.percent?.includes(column) ? null : vatNumber(r.cells[column]);
    return read && !read.percent && read.value > 0 ? [read.value] : [];
  });
  if (values.some((v) => v < 1 && KNOWN_RATES.includes(Math.round(v * 10_000) / 100))) return 'fraction';
  return values.length && values.every((v) => v < 10) && values.some((v) => !KNOWN_RATES.includes(v)) ? 'code' : 'rate';
}
/** Baz puan */
export function readVat(row: TableRow, column: number, style: VatStyle): Read<number> {
  const cell = row.cells[column];
  const text = readText(cell);
  if (!text) return none;
  const read = vatNumber(cell);
  if (!read) return fail(`${shown(text)} oran olarak okunamadı. 1, 10 ya da 20 gibi yazın`);
  let rate = read.value;
  if (row.percent?.includes(column)) {
    // %2000 diye bir oran yoktur; yüzde biçimli hücreye 20 yazılmıştır.
    if (rate <= 1) rate *= 100;
  } else if (!read.percent && rate > 0) {
    if (style === 'code') return fail(`${shown(text)} oran değil, kasa grubu numarası gibi görünüyor. Gerçek oranı yazın, ör. 20, ya da geri gidip KDV oranı sütununu “Yok” yapın`);
    if (style === 'fraction') {
      if (rate === 1) return fail(`${shown(text)} belirsiz; sütundaki diğer oranlar 0,20 biçiminde. Hepsini 20 gibi yazın`);
      // %2000 olamaz; 1'den büyük sayı zaten oranın kendisidir.
      if (rate < 1) rate *= 100;
    }
  }
  const value = Math.round(rate * 100);
  if (value < 0 || value >= 10_000) return fail(`${shown(text)} geçerli bir oran değil`);
  return { value, issues: KNOWN_RATES.includes(value / 100) ? [] : [{ level: 'warning', text: `%${plain(value * 10_000)} alışılmış bir oran değil, kontrol edin` }] };
}

/* ---------- Birim ---------- */

const UNIT_WORDS: Record<Unit, string> = {
  adet: 'adet ad adt tane ta pcs pc piece pieces ea each c62 niu',
  paket: 'paket pkt pk pak pake',
  koli: 'koli kol kl',
  kg: 'kg kgm kilo kilogram kgr',
  g: 'g gr gram grm',
  litre: 'litre lt l ltr',
  ml: 'ml mlt mililitre',
  metre: 'metre m mt mtr',
};
const UNIT_MAP = new Map(Object.entries(UNIT_WORDS).flatMap(([unit, words]) => words.split(' ').map((w) => [w, unit as Unit] as const)));
export const unitKey = (text: string): string => searchKey(text.normalize('NFC')).replace(/[^a-z0-9]+/g, ' ').trim();
export const unitOf = (text: string): Unit | null => UNIT_MAP.get(unitKey(text)) ?? null;

/* ---------- Barkod ---------- */

/** 8,69E+12 · 8.69E+012 · 8,69E12; "12E5" gibi harfli kodlar sayı değildir. */
const SCIENTIFIC = /^(\d+)(?:[.,](\d+)E\+?|E\+)0*(\d{1,2})$/i;
/** Binlik ayraçlı yazılmış uzun sayı: 8.690.504.123.456 */
function grouped(code: string): { digits: string; valid: boolean } | null {
  if (!/^\d{1,3}(?:(?:\.\d{3}){2,}|(?:,\d{3}){2,})(?:[.,]0{1,2})?$/.test(code)) return null;
  const digits = code.replace(/[.,]0{1,2}$/, '').replace(/[.,]/g, '');
  const valid = checkDigitValid(digits) === true;
  return valid || digits.length >= 12 ? { digits, valid } : null;
}
/** Ayraçlar genişten dara; bir parça bütünüyle kayıtlı bir barkodsa daha fazla bölünmez. */
const SPLITS = [/[\r\n]+/, /\s*\|\s*/, /;\s+/, /;/, /,\s+/, /,/, /\s+\/\s+/, /(?<=\d{8})\/(?=\d{8})/, /(?<=\d{7})\s+(?=\d{7})/, /(?<=\d{13})\s+|\s+(?=\d{13}(?!\d))/, /(?<=\d{8})\s*-\s*(?=\d{8})/];
function split(text: string, known: (code: string) => boolean, level = 0): string[] {
  const code = text.trim();
  if (!code) return [];
  if (level === SPLITS.length || SCIENTIFIC.test(code) || /^\d+[.,]0+$/.test(code) || grouped(code) || known(normalizeBarcode(code))) return [code];
  return code.split(SPLITS[level]).flatMap((part) => split(part, known, level + 1));
}
const MAX_BARCODE = 100;
export function readBarcodes(cells: (Cell | undefined)[], known: (code: string) => boolean): Read<string[]> {
  const codes: string[] = [];
  const issues: Omit<Issue, 'field'>[] = [];
  const error = (text: string) => issues.push({ level: 'error', text });
  for (const cell of cells) {
    if (typeof cell === 'number') {
      if (!Number.isInteger(cell) || cell < 0) error(`${shown(String(cell).replace('.', ','))} barkod olamaz`);
      // Excel sayıda 15 basamak saklar; fazlası dosyaya sıfır olarak yazılmıştır.
      else if (cell >= 1e15) error('Excel 15 haneden uzun sayının sonunu sıfırlar, gerçek numara dosyada yok. Hücreyi Metin biçimine çevirip barkodu yeniden yazın');
      else if (cell > 0) codes.push(normalizeBarcode(String(cell)));
      continue;
    }
    if (dateLike(cell)) { error(`hücrede barkod yerine tarih var (${readText(cell)})`); continue; }
    const text = readText(cell);
    if (EXCEL_ERROR.test(text)) { error(`hücrede Excel hatası var (${text})`); continue; }
    for (const code of split(text, known)) {
      if (known(normalizeBarcode(code))) { codes.push(normalizeBarcode(code)); continue; }
      const number = grouped(code);
      if (number) {
        if (number.valid) codes.push(normalizeBarcode(number.digits));
        else error(`${shown(code)} binlik ayraçlı bir sayı, hangi barkod olduğu belli değil. Ayraçları silip yeniden yazın`);
        continue;
      }
      const sci = SCIENTIFIC.exec(code);
      if (sci) {
        const digits = sci[1] + (sci[2] ?? '');
        const length = sci[1].length + Number(sci[3]);
        if (digits.length !== length) {
          error(`${shown(code)} Excel’in kısalttığı bir sayı, gerçek numara dosyada yok. Kaynak dosyada sütunu Sayı (ondalıksız) ya da Metin biçimine çevirip yeniden kaydedin`);
        } else codes.push(normalizeBarcode(digits));
        continue;
      }
      const clean = normalizeBarcode(stripControl(code.replace(/^(\d{7,})[.,]0+$/, '$1').replace(/^['’](?=\d)/, '')));
      if (clean.length > MAX_BARCODE) error(`barkod ${MAX_BARCODE} karakterden uzun`);
      else if (clean && !/^0+$/.test(clean) && !isBlank(clean)) codes.push(clean);
    }
  }
  return { value: [...new Set(codes)], issues };
}

/* ---------- Satır ---------- */

export interface ParsedRow {
  line: number;
  name: string;
  barcodes: string[];
  category: string;
  group: string;
  brand: string;
  unit: string;
  location: string;
  description: string;
  batch: string;
  /** Milyonda bir TL, dosyadaki hâliyle (KDV hariç olabilir) */
  purchase: number | null;
  sale: number | null;
  discount: number | null;
  vat: number | null;
  expiry: Day | null;
  /** Birim belli olunca okunur */
  quantities: Record<'stock' | 'minimum' | 'maximum', Cell | undefined>;
  issues: Issue[];
}
export interface ColumnContext {
  mapping: Mapping;
  styles: Partial<Record<ImportField, NumberStyle>>;
  vat: VatStyle;
  dates: DateOrder;
  date1904: boolean;
  known: (barcode: string) => boolean;
}
const NUMBERS = ['purchase', 'sale', 'discount', 'stock', 'minimum', 'maximum'] as const;

export function columnContext(table: Table, rows: TableRow[], mapping: Mapping, known: (barcode: string) => boolean): ColumnContext {
  const cells = (field: ImportField) => {
    const column = columnOf(mapping, field);
    return column === undefined ? [] : rows.map((r) => r.cells[column]);
  };
  return {
    mapping, known, date1904: !!table.date1904, vat: detectVatStyle(rows, columnOf(mapping, 'vat')), dates: detectDateOrder(cells('expiry')),
    styles: Object.fromEntries(NUMBERS.map((f) => [f, detectNumberStyle(cells(f))])),
  };
}

function readExpiry(cell: Cell | undefined, context: ColumnContext): Read<Day> {
  const text = readText(cell);
  // Tarih girilmemiş satırlara bazı programlar 00.00.0000 ya da 01.01.1900 yazar.
  if (!text || /^0+([./-]0+)*$/.test(text) || (typeof cell === 'object' && (cell.day ?? '') < '1950') || /^\d{1,2}[./-]\d{1,2}[./-]1[89]\d\d/.test(text)) return none;
  const day = parseDate(cell, context.dates, context.date1904)?.day ?? parseDayText(text);
  if (!day || day < '2000-01-01' || day >= '2100-01-01') return fail(`${shown(text)} tarih olarak okunamadı. Gün.ay.yıl olarak yazın, ör. 31.12.2027`);
  return { value: day, issues: [] };
}

export function parseRow(row: TableRow, context: ColumnContext): ParsedRow {
  const { mapping } = context;
  const issues: Issue[] = [];
  const at = (field: ImportField): Cell | undefined => {
    const column = columnOf(mapping, field);
    return column === undefined ? undefined : row.cells[column];
  };
  const take = <T>(field: ImportField, read: Read<T>): T | null => {
    for (const { level, text } of read.issues) issues.push({ field, level, text: `${IMPORT_LABELS[field]}: ${text}.` });
    return read.value;
  };
  const broken = new Set<ImportField>();
  for (const field of Object.keys(mapping) as ImportField[]) {
    if (mapping[field]?.some((c) => row.uncalculated?.includes(c))) {
      take(field, fail('formülün sonucu dosyada kayıtlı değil. Dosyayı Excel’de açıp kaydedin'));
      broken.add(field);
    } else if (field !== 'barcode' && typeof at(field) === 'string' && EXCEL_ERROR.test((at(field) as string).trim())) {
      take(field, fail(`hücrede Excel hatası var (${(at(field) as string).trim()})`));
      broken.add(field);
    }
  }
  const usable = (field: ImportField) => (broken.has(field) ? undefined : at(field));
  const line = (field: ImportField) => {
    const text = cleanLine(readText(usable(field)));
    // "1-2" rafını ya da "3/5" adını Excel kendiliğinden tarihe çevirir.
    if (text && dateLike(usable(field))) issues.push({ field, level: 'warning', text: `${IMPORT_LABELS[field]}: hücrede tarih var, ${shown(text)} olarak alındı. Excel yazıyı tarihe çevirmiş olabilir.` });
    return text;
  };
  const amount = (field: 'purchase' | 'sale' | 'discount') => take(field, readAmount(usable(field), context.styles[field] ?? 'unknown'));
  const vatColumn = columnOf(mapping, 'vat');
  return {
    line: row.line, issues,
    name: line('name'), category: line('category'), group: line('group'), brand: line('brand'), unit: line('unit'), location: line('location'), batch: line('batch'),
    description: cleanText(readText(usable('description'))),
    barcodes: take('barcode', readBarcodes((mapping.barcode ?? []).map((c) => row.cells[c]), context.known)) ?? [],
    purchase: amount('purchase'), sale: amount('sale'), discount: amount('discount'),
    vat: vatColumn === undefined || broken.has('vat') ? null : take('vat', readVat(row, vatColumn, context.vat)),
    expiry: take('expiry', readExpiry(usable('expiry'), context)),
    quantities: { stock: usable('stock'), minimum: usable('minimum'), maximum: usable('maximum') },
  };
}
