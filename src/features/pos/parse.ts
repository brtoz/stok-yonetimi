import { strFromU8 } from 'fflate';

import { isDay, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { parseMoney } from '@/lib/numbers';
import { searchKey } from '@/lib/text';
import { fromSerial, MAX_ROWS, readXlsx, type Cell, type DateCell, type Table } from '@/lib/xlsxRead';
import type { MethodGroup } from '@/services/domain';

/* ---------- Dosya -> tablo ---------- */

/** Windows-1254'ün Latin-1'den ayrılan karakterleri. Hermes'in TextDecoder'ı bu kodlamayı içermeyebilir. */
const CP1254: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9f: 'Ÿ',
  0xd0: 'Ğ', 0xdd: 'İ', 0xde: 'Ş', 0xf0: 'ğ', 0xfd: 'ı', 0xfe: 'ş',
};

function isUtf8(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) continue;
    const extra = b >= 0xc2 && b <= 0xdf ? 1 : b >= 0xe0 && b <= 0xef ? 2 : b >= 0xf0 && b <= 0xf4 ? 3 : 0;
    if (!extra) return false;
    for (let k = 0; k < extra; k++) if ((bytes[++i] & 0xc0) !== 0x80) return false;
  }
  return true;
}
function chars(count: number, code: (index: number) => number): string {
  let text = '';
  for (let i = 0; i < count; i += 8192) {
    text += String.fromCharCode(...Array.from({ length: Math.min(8192, count - i) }, (_, k) => code(i + k)));
  }
  return text;
}
const utf16 = (b: Uint8Array, start: number, little: boolean) =>
  chars((b.length - start) >> 1, (i) => (little ? b[start + i * 2] | (b[start + i * 2 + 1] << 8) : (b[start + i * 2] << 8) | b[start + i * 2 + 1]));

export function decodeText(b: Uint8Array): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return strFromU8(b.subarray(3));
  if (b[0] === 0xff && b[1] === 0xfe) return utf16(b, 2, true);
  if (b[0] === 0xfe && b[1] === 0xff) return utf16(b, 2, false);
  // BOM'suz UTF-16: rakam ve ayraçların bir baytı hep sıfırdır
  const sample = b.subarray(0, 2000);
  const zeros = [0, 0];
  sample.forEach((v, i) => { if (v === 0) zeros[i % 2]++; });
  if (zeros[1] > sample.length / 4) return utf16(b, 0, true);
  if (zeros[0] > sample.length / 4) return utf16(b, 0, false);
  if (isUtf8(b)) return strFromU8(b);
  return chars(b.length, (i) => (CP1254[b[i]] ?? String.fromCharCode(b[i])).charCodeAt(0));
}

export function splitCsv(text: string, delimiter: string, limit = Infinity): Table['rows'] {
  const rows: Table['rows'] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim())) rows.push({ line: rowLine, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < text.length && rows.length < limit; i++) {
    const c = text[i];
    if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && !cell.trim()) {
      quoted = true;
      cell = '';
    } else if (c === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') continue;
      endRow();
      rowLine = line;
    } else cell += c;
  }
  if (rows.length < limit && (cell || cells.length)) endRow();
  return rows;
}

export function parseCsv(input: string): Table {
  const declared = /^\uFEFF?"?sep=(.)"?\r?\n/i.exec(input);
  const text = declared ? `\n${input.slice(declared[0].length)}` : input.replace(/^\uFEFF/, '');
  let delimiter = declared?.[1] ?? ';';
  if (!declared) {
    let best = 0;
    for (const candidate of [';', '\t', ',', '|']) {
      const counts = new Map<number, number>();
      for (const row of splitCsv(text, candidate, 60)) if (row.cells.length > 1) counts.set(row.cells.length, (counts.get(row.cells.length) ?? 0) + 1);
      // En çok satırın aynı sayıda sütuna bölündüğü ayraç; eşitlikte çok sütun
      const score = Math.max(0, ...[...counts].map(([columns, n]) => n * 1000 + columns));
      if (score > best) { best = score; delimiter = candidate; }
    }
  }
  const rows = splitCsv(text, delimiter, MAX_ROWS + 1);
  if (rows.length > MAX_ROWS) throw new AppError(`Dosyada ${MAX_ROWS} satırdan fazla veri var. Dosyayı bölerek aktarın.`);
  if (!rows.length) throw new AppError('Dosya boş.');
  return { name: 'CSV', rows };
}

export const MAX_FILE_SIZE = 15 * 1024 * 1024;
/** Uzantıya değil içeriğe bakar: Android dosya seçicisinin bildirdiği tür güvenilir değildir. */
export function readTables(bytes: Uint8Array): { source: 'xlsx' | 'csv'; tables: Table[] } {
  if (!bytes.length) throw new AppError('Dosya boş.');
  if (bytes.length > MAX_FILE_SIZE) throw new AppError('Dosya 15 MB sınırını aşıyor.');
  const magic = chars(Math.min(4, bytes.length), (i) => bytes[i]);
  if (magic.startsWith('PK')) return { source: 'xlsx', tables: readXlsx(bytes) };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new AppError('Eski .xls veya şifreli Excel dosyası okunamaz. Dosyayı .xlsx ya da CSV olarak kaydedin.');
  if (magic === '%PDF') throw new AppError('PDF raporu aktarılamaz. Excel veya CSV seçin ya da toplamları elle girin.');
  const text = decodeText(bytes);
  if (text.includes('\u0000')) throw new AppError('Dosya türü tanınmadı. Excel (.xlsx) veya CSV seçin.');
  if (/^\s*<(!doctype|html|table|\?xml)/i.test(text)) throw new AppError('Bu dosya bir web sayfası. Excel’de açıp .xlsx olarak kaydedin.');
  return { source: 'csv', tables: [parseCsv(text)] };
}

/* ---------- Başlık ve sütun eşleme ---------- */

export const FIELDS = ['date', 'time', 'number', 'amount', 'method', 'kind', 'status'] as const;
export type FieldKey = (typeof FIELDS)[number];
export const FIELD_LABELS: Record<FieldKey, string> = {
  date: 'Tarih (saat içerebilir)', time: 'Saat', number: 'İşlem / fiş / onay no', amount: 'Tutar',
  method: 'Ödeme tipi', kind: 'İşlem tipi (satış, iade)', status: 'Durum (onaylı, iptal)',
};
export type Mapping = Record<FieldKey, number | null>;

/** Her alan için öncelik sırasıyla başlık kalıpları. */
const SYNONYMS: Record<FieldKey, RegExp[]> = {
  date: [/^(islem |satis |fis )?tarihi?$/, /^(islem |satis |fis )?(tarihi? (ve )?saati?|zamani?)$/, /^(transaction |sale )?(date( time)?|datetime|timestamp)$/, /tarih|\bdate\b|^gun$/],
  time: [/^(islem |satis |fis )?saati?$/, /^(transaction )?(time|hour)$/, /\bsaat/],
  number: [/onay|provizyon|auth|approval/, /slip/, /^(islem|fis|satis|belge|makbuz) ?(no|numarasi|id|kodu)?$/, /(islem|fis|belge|makbuz|dekont|transaction|receipt|ticket|order).*(no|num|numarasi|number|id|kodu)$/, /referans|reference|^rrn$|^stan$/, /^(no|numara|number|id)$/],
  amount: [/^(islem |satis |brut |toplam |odeme |cekim )?tutari?( tl| try)?$/, /^(transaction |gross |total )?amount( tl| try)?$/, /tutar|amount/, /^(genel )?toplam( tl)?$|^total$|^bedel$/],
  method: [/odeme.*(tip|tur|yontem|sekil|sekli|arac)/, /payment|tender/, /^odeme$/, /kart (tipi|turu)|card type/, /^(kart|card)$/],
  kind: [/^(islem|satis|fis|transaction) ?(tipi|turu|type)$/, /^(tip|tur|tipi|turu|type)$/, /^islem$/, /^(iade|iptal|refund)(?!.*tutar)/],
  status: [/durum|status|sonuc|result/],
};
const NOT_AMOUNT = /komisyon|kdv|vergi|indirim|bakiye|taksit|iade|puan|hesaba|commission|fee|tax|vat|discount|balance/;
const NOT_DATE = /valor|vade|odeme tarihi|hesaba|gun sonu|value date|due/;
const headerKey = (cell: Cell | undefined) => (typeof cell === 'string' ? searchKey(cell).replace(/[^a-z0-9]+/g, ' ').trim() : '');

export function guessMapping(header: Cell[]): Mapping {
  const keys = header.map(headerKey);
  const mapping = Object.fromEntries(FIELDS.map((f) => [f, null])) as Mapping;
  const used = new Set<number>();
  for (const field of ['date', 'time', 'amount', 'method', 'kind', 'status', 'number'] as FieldKey[]) {
    for (const pattern of SYNONYMS[field]) {
      const at = keys.findIndex((key, i) => key.length > 0 && key.length <= 40 && !used.has(i) && pattern.test(key)
        && !(field === 'amount' && NOT_AMOUNT.test(key)) && !(field === 'date' && NOT_DATE.test(key)));
      if (at < 0) continue;
      mapping[field] = at;
      used.add(at);
      break;
    }
  }
  return mapping;
}

const mappedCount = (m: Mapping) => FIELDS.filter((f) => m[f] !== null).length;
/** Başlık satırının `rows` içindeki sırası; yoksa null. */
export function findHeader(table: Table): number | null {
  let best: { index: number; score: number } | null = null;
  for (const [index, row] of table.rows.slice(0, 40).entries()) {
    const mapping = guessMapping(row.cells);
    const score = mappedCount(mapping);
    if (mapping.amount !== null && score >= 2 && score > (best?.score ?? 0)) best = { index, score };
  }
  return best?.index ?? null;
}
export interface Layout { header: number | null; mapping: Mapping }
export function detectLayout(table: Table): Layout {
  const header = findHeader(table);
  return { header, mapping: guessMapping(header === null ? [] : table.rows[header].cells) };
}
/** Başlığı en iyi tanınan sayfa */
export function bestTable(tables: Table[]): number {
  const scores = tables.map((t) => mappedCount(detectLayout(t).mapping) * 1000 + Math.min(t.rows.length, 999));
  return scores.indexOf(Math.max(...scores));
}
export const columnCount = (table: Table) => table.rows.slice(0, 200).reduce((n, r) => Math.max(n, r.cells.length), 0);
export function columnNames(table: Table, header: number | null): string[] {
  const cells = header === null ? [] : table.rows[header].cells;
  return Array.from({ length: columnCount(table) }, (_, i) => cellText(cells[i]).trim() || `Sütun ${i + 1}`);
}

/* ---------- Hücre değerleri ---------- */

const pad = (n: number) => String(n).padStart(2, '0');
export const formatMinutes = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export function cellText(cell: Cell | undefined): string {
  if (cell === undefined) return '';
  if (typeof cell !== 'object') return String(cell);
  return [cell.day, cell.minutes === null ? null : formatMinutes(cell.minutes)].filter(Boolean).join(' ');
}

const MONTH_KEYS = ['oca', 'sub', 'mar', 'nis', 'may', 'haz', 'tem', 'agu', 'eyl', 'eki', 'kas', 'ara'];
const MONTH_KEYS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export function parseTime(cell: Cell | undefined): number | null {
  if (cell === undefined) return null;
  if (typeof cell === 'object') return cell.minutes ?? (cell.day ? null : 0);
  if (typeof cell === 'number' && cell >= 0 && cell < 1) return Math.floor(Math.round(cell * 86_400) / 60) % 1440;
  const text = searchKey(String(cell));
  const m = /^(\d{1,2})[:.](\d{2})(?:[:.](\d{2})(?:[.,]\d+)?)?\s*(am|pm|oo|os)?$/.exec(text) ?? /^(\d{1,2})(\d{2})(\d{2})?$/.exec(text.length % 2 ? `0${text}` : text);
  if (!m) return null;
  let hour = Number(m[1]);
  if (m[4]) hour = (hour % 12) + (m[4] === 'pm' || m[4] === 'os' ? 12 : 0);
  return hour < 24 && Number(m[2]) < 60 ? hour * 60 + Number(m[2]) : null;
}

export type DateOrder = 'dmy' | 'mdy';
/** Türkçe sıra varsayılır; dosyada yalnızca ay-gün sırasıyla geçerli bir tarih varsa ona geçilir. */
export function detectDateOrder(cells: (Cell | undefined)[]): DateOrder {
  let mdy = false;
  for (const cell of cells) {
    const m = typeof cell === 'string' ? /^\s*(\d{1,2})[./-](\d{1,2})[./-]\d{2,4}/.exec(cell) : null;
    if (!m) continue;
    if (Number(m[1]) > 12) return 'dmy';
    // Noktalı yazımda sıra hep gün.ay'dır; hatalı tek bir satır bütün dosyayı ay-gün sırasına çevirmesin.
    if (Number(m[2]) > 12 && !/^\s*\d+\./.test(m[0])) mdy = true;
  }
  return mdy ? 'mdy' : 'dmy';
}

export function parseDate(cell: Cell | undefined, order: DateOrder = 'dmy', date1904 = false): DateCell | null {
  if (cell === undefined || cell === '') return null;
  if (typeof cell === 'object') return cell.day && isDay(cell.day) ? cell : null;
  const text = String(cell).trim();
  const make = (y: string, m: number, d: string, rest = ''): DateCell | null => {
    const day = `${y.length === 2 ? `20${y}` : y}-${pad(m)}-${pad(Number(d))}`;
    const time = rest.replace(/^[\sT,-]+/, '');
    const minutes = time ? parseTime(time) : null;
    return isDay(day) && !(time && minutes === null) ? { day, minutes } : null;
  };
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(text)) {
    const d = new Date(text.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isNaN(d.getTime()) ? null : { day: toDay(d), minutes: d.getHours() * 60 + d.getMinutes() };
  }
  let m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?!\d)(.*)$/.exec(text);
  if (m) return make(m[1], Number(m[2]), m[3], m[4]);
  m = /^(\d{1,2})[-./](\d{1,2})[-./](\d{4}|\d{2})(?!\d)(.*)$/.exec(text);
  if (m) return order === 'dmy' ? make(m[3], Number(m[2]), m[1], m[4]) : make(m[3], Number(m[1]), m[2], m[4]);
  m = /^(20\d{2})(\d{2})(\d{2})(?!\d)(.*)$/.exec(text);
  if (m) return make(m[1], Number(m[2]), m[3], m[4]);
  m = /^(\d{1,2})[\s.-]+([a-z]{3})[a-z]*[\s.,-]+(\d{4})(?!\d)(.*)$/.exec(searchKey(text));
  if (m) {
    const month = Math.max(MONTH_KEYS.indexOf(m[2]), MONTH_KEYS_EN.indexOf(m[2]));
    return month < 0 ? null : make(m[3], month + 1, m[1], m[4]);
  }
  const serial = Number(text.replace(',', '.'));
  return serial > 36_000 && serial < 80_000 ? fromSerial(serial, date1904) : null;
}

export function parseAmount(cell: Cell | undefined): number | null {
  if (typeof cell === 'number') {
    const kurus = Math.round(cell * 100);
    return Number.isSafeInteger(kurus) && Math.abs(cell * 100 - kurus) < 0.01 ? kurus : null;
  }
  if (typeof cell !== 'string') return null;
  let text = cell.replace(/[\u2212\u2013]/g, '-').replace(/[\s\u00a0₺]|TL|TRY/gi, '');
  let negative = false;
  if (/^\(.+\)$/.test(text)) { negative = true; text = text.slice(1, -1); }
  if (/.-$/.test(text)) { negative = true; text = text.slice(0, -1); }
  // Üç haneli son grup kuruş olamaz: 1,234 İngilizce binlik ayracıdır
  if (/^[+-]?[1-9]\d{0,2}(,\d{3})+$/.test(text)) text = text.replace(/,/g, '');
  const value = parseMoney(text);
  return value === null ? null : negative ? -Math.abs(value) : value;
}

/** Kart/nakit/diğer; tanınmayan metin için null (yöntemi belirsiz). */
export function parseMethod(text: string): MethodGroup | null {
  const key = searchKey(text);
  if (/havale|\beft\b|\bfast\b|transfer|\bcek\b|yemek|sodexo|pluxee|multinet|edenred|ticket|setcard|metropol|\bqr\b|karekod|veresiye|hediye|puan/.test(key)) return 'other';
  if (/nakit|\bcash\b/.test(key)) return 'cash';
  if (/kart|\bcard\b|kredi|credit|debit|visa|master|troy|amex|maestro|\bpos\b|temassiz|contactless|^banka$/.test(key)) return 'card';
  return /^(diger|other)/.test(key) ? 'other' : null;
}

/* ---------- Tablo -> işlemler ---------- */

export type ReportType = 'pos' | 'register';
export interface PosRow {
  line: number;
  day: Day;
  minutes: number | null;
  number: string | null;
  /** İade ise negatif (kuruş) */
  amount: number;
  group: MethodGroup | null;
  rawMethod: string | null;
}
export interface SkippedRow { line: number; kind: 'error' | 'excluded' | 'total'; reason: string; text: string }
export interface ParseResult { rows: PosRow[]; skipped: SkippedRow[] }

const TOTAL_LABEL = /^((genel|ara|gun|gunluk|grand|sub) ?)?(toplam|toplami|total)( tutar| satis)?$/;
const TOTAL_PREFIX = /^((genel|ara|gun|gunluk|grand|sub) ?)?(toplam|total)/;

export function parseRows(table: Table, { header, mapping }: Layout, options: { type: ReportType; fallbackDay?: Day; today?: Day }): ParseResult {
  const rows: PosRow[] = [];
  const skipped: SkippedRow[] = [];
  const today = options.today ?? toDay();
  const body = table.rows.slice(header === null ? 0 : header + 1);
  const at = (cells: Cell[], field: FieldKey) => (mapping[field] === null ? undefined : cells[mapping[field]]);
  const textAt = (cells: Cell[], field: FieldKey) => cellText(at(cells, field)).trim();
  // "İade mi?" / "İptal" gibi evet-hayır sütunları
  const flag = header === null || mapping.kind === null ? undefined : /^(iade|iptal)/.exec(headerKey(table.rows[header].cells[mapping.kind]).replace(/^refund/, 'iade'))?.[1];
  const order = detectDateOrder(body.map((r) => at(r.cells, 'date')));

  for (const { line, cells } of body) {
    const skip = (kind: SkippedRow['kind'], reason: string) =>
      skipped.push({ line, kind, reason, text: cells.map(cellText).filter((t) => t.trim()).join(' · ') });
    const date = mapping.date === null ? null : parseDate(at(cells, 'date'), order, table.date1904);
    // Tarihli satırda "Total Gaz" gibi bir açıklama toplam sayılmasın
    if (cells.some((c) => (date ? TOTAL_LABEL : TOTAL_PREFIX).test(headerKey(c)))) { skip('total', 'Toplam satırı'); continue; }
    if (header !== null && FIELDS.every((f) => mapping[f] === null || headerKey(at(cells, f)) === headerKey(at(table.rows[header].cells, f)))) {
      skip('total', 'Yinelenen başlık'); continue;
    }

    const day = date?.day ?? (mapping.date === null ? options.fallbackDay : undefined);
    if (!day) { skip('error', textAt(cells, 'date') ? 'Tarih okunamadı' : 'Tarih boş'); continue; }
    if (day > today) { skip('error', 'Tarih gelecekte'); continue; }

    const value = parseAmount(at(cells, 'amount'));
    if (value === null) { skip('error', textAt(cells, 'amount') ? 'Tutar okunamadı' : 'Tutar boş'); continue; }
    if (value === 0) { skip('excluded', 'Tutar sıfır'); continue; }

    const status = searchKey(textAt(cells, 'status'));
    if (/iptal|cancel|void/.test(status)) { skip('excluded', 'Dosyada iptal edilmiş'); continue; }
    if (/\bred|basarisiz|hata|onaylanmadi|declin|fail|error|unsuccessful/.test(status)) { skip('excluded', 'Dosyada başarısız işlem'); continue; }

    const time = textAt(cells, 'time');
    const minutes = time ? parseTime(at(cells, 'time')) : date?.minutes ?? null;
    if (time && minutes === null && typeof at(cells, 'time') !== 'object') { skip('error', 'Saat okunamadı'); continue; }

    const rawMethod = textAt(cells, 'method') || null;
    const group = rawMethod ? parseMethod(rawMethod) : null;
    if (options.type === 'pos' && group && group !== 'card') { skip('excluded', 'Kart dışı ödeme (kart raporu seçili)'); continue; }

    const flagged = flag && /^(evet|e|x|1|yes|y|true|var)$/.test(searchKey(textAt(cells, 'kind')));
    if (flagged && flag !== 'iade') { skip('excluded', 'Dosyada iptal edilmiş'); continue; }
    const kind = `${flagged ? flag : searchKey(textAt(cells, 'kind'))} ${status}`;
    const refund = /iade|refund|return/.test(kind);
    const cancel = /iptal|cancel|void|reversal/.test(kind);
    // "İade iptali" satışı geri getirir, eksi yazılmaz
    const amount = refund !== cancel ? -Math.abs(value) : value;
    rows.push({ line, day, minutes, number: textAt(cells, 'number') || null, amount, group, rawMethod });
  }
  // Saat bilgisi taşımayan dosyalarda her satır 00:00 görünür
  if (rows.every((r) => r.minutes === 0)) rows.forEach((r) => { r.minutes = null; });
  return { rows, skipped };
}

/** Dosyada kart dışı ödeme varsa kasa raporudur. */
export const guessType = (table: Table, layout: Layout): ReportType =>
  parseRows(table, layout, { type: 'register', fallbackDay: '2000-01-01' }).rows.some((r) => r.group === 'cash' || r.group === 'other') ? 'register' : 'pos';

export const normalizeNumber = (text: string | null | undefined): string =>
  (text ?? '').toLocaleUpperCase('en-US').replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');

/** Aynı satırlar dosya içinde sıra numarasıyla ayrılır; yeniden aktarımda aynı parmak izleri çıkar. */
export function withFingerprints<T extends PosRow>(rows: T[]): (T & { base: string; occurrence: number })[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = [row.day, row.minutes ?? '', normalizeNumber(row.number), row.amount, row.group ?? ''].join('|');
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { ...row, base, occurrence };
  });
}
