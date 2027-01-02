import { toDay, type Day } from '@/lib/dates';
import { parseMoney } from '@/lib/numbers';
import { cellText, columnCount, detectDateOrder, parseDate, parseTime } from '@/lib/tableFile';
import { searchKey } from '@/lib/text';
import type { Cell, Table } from '@/lib/xlsxRead';
import { isCreditText, type MethodGroup } from '@/services/domain';

export { cellText, decodeText, formatMinutes, parseCsv, parseDate, parseTime, readTables } from '@/lib/tableFile';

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
export function columnNames(table: Table, header: number | null): string[] {
  const cells = header === null ? [] : table.rows[header].cells;
  return Array.from({ length: columnCount(table) }, (_, i) => cellText(cells[i]).trim() || `Sütun ${i + 1}`);
}

/* ---------- Hücre değerleri ---------- */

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
  // "Veresiye tahsilatı nakit" veresiye değil, kasaya giren paradır
  const key = isCreditText(text) ? searchKey(text) : searchKey(text).replace('veresiye', '');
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
    if (options.type === 'pos' && ((group && group !== 'card') || isCreditText(rawMethod))) { skip('excluded', 'Kart dışı ödeme (kart raporu seçili)'); continue; }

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
  parseRows(table, layout, { type: 'register', fallbackDay: '2000-01-01' }).rows.some((r) => r.group === 'cash' || r.group === 'other' || isCreditText(r.rawMethod)) ? 'register' : 'pos';

export const normalizeNumber = (text: string | null | undefined): string =>
  (text ?? '').toLocaleUpperCase('en-US').replace(/[^A-Z0-9]/g, '').replace(/^0+/, '');

/** Aynı satırlar dosya içinde sıra numarasıyla ayrılır; yeniden aktarımda aynı parmak izleri çıkar. */
export function withFingerprints<T extends PosRow>(rows: T[]): (T & { base: string; occurrence: number })[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    // Önceki sürüm "veresiye" geçen her satırı 'other' sayıyordu; aynı dosya yeniden gelince mükerrer olduğu anlaşılsın.
    const group = searchKey(row.rawMethod ?? '').includes('veresiye') ? 'other' : row.group ?? '';
    const base = [row.day, row.minutes ?? '', normalizeNumber(row.number), row.amount, group].join('|');
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { ...row, base, occurrence };
  });
}
