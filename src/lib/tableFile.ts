import { strFromU8 } from 'fflate';

import { isDay, toDay } from './dates';
import { AppError } from './errors';
import { finish, type Steps } from './steps';
import { searchKey } from './text';
import { fromSerial, MAX_ROWS, xlsxSteps, type Cell, type DateCell, type Table, type XlsxMessages } from './xlsxRead';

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
export interface FileMessages { xlsx?: XlsxMessages; legacy: string; encrypted: string; pdf: string; unknown: string; html: string }
const OLD_EXCEL = 'Eski .xls veya şifreli Excel dosyası okunamaz. Dosyayı .xlsx ya da CSV olarak kaydedin.';
const MESSAGES: FileMessages = {
  legacy: OLD_EXCEL, encrypted: OLD_EXCEL,
  pdf: 'PDF raporu aktarılamaz. Excel veya CSV seçin ya da toplamları elle girin.',
  unknown: 'Dosya türü tanınmadı. Excel (.xlsx) veya CSV seçin.',
  html: 'Bu dosya bir web sayfası. Excel’de açıp .xlsx olarak kaydedin.',
};
export interface TableFile { source: 'xlsx' | 'csv'; tables: Table[] }

/** Parolalı .xlsx, eski .xls ile aynı kapta durur; içindeki "EncryptedPackage" adı ayırt eder. */
function isEncrypted(bytes: Uint8Array): boolean {
  const name = [...'EncryptedPackage'].flatMap((c) => [c.charCodeAt(0), 0]);
  for (let i = bytes.indexOf(name[0]); i >= 0; i = bytes.indexOf(name[0], i + 1)) {
    if (name.every((code, k) => bytes[i + k] === code)) return true;
  }
  return false;
}

export const readTables = (bytes: Uint8Array): TableFile => finish(tableSteps(bytes));
/** Uzantıya değil içeriğe bakar: Android dosya seçicisinin bildirdiği tür güvenilir değildir. */
export function* tableSteps(bytes: Uint8Array, messages: FileMessages = MESSAGES): Steps<TableFile> {
  if (!bytes.length) throw new AppError('Dosya boş.');
  if (bytes.length > MAX_FILE_SIZE) throw new AppError('Dosya 15 MB sınırını aşıyor.');
  const magic = chars(Math.min(4, bytes.length), (i) => bytes[i]);
  if (magic.startsWith('PK')) return { source: 'xlsx', tables: yield* xlsxSteps(bytes, messages.xlsx) };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new AppError(isEncrypted(bytes) ? messages.encrypted : messages.legacy);
  if (magic === '%PDF') throw new AppError(messages.pdf);
  const text = decodeText(bytes);
  yield 0.5;
  if (text.includes('\u0000')) throw new AppError(messages.unknown);
  if (/^\s*<(!doctype|html|table|\?xml)/i.test(text)) throw new AppError(messages.html);
  return { source: 'csv', tables: [parseCsv(text)] };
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

export const columnCount = (table: Table) => table.rows.slice(0, 200).reduce((n, r) => Math.max(n, r.cells.length), 0);
