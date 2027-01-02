import { XMLParser } from 'fast-xml-parser';
import { strFromU8, unzipSync } from 'fflate';

import { AppError } from './errors';
import { finish, type Steps } from './steps';

/** Tarih/saat biçimli hücre. Yalnız saat tutan hücrede `day`, yalnız tarih tutan hücrede `minutes` null olur. */
export interface DateCell { day: string | null; minutes: number | null }
export type Cell = string | number | DateCell;
export interface TableRow {
  line: number;
  cells: Cell[];
  /** Yüzde biçimli hücrelerin sütunları: 0,2 değeri ekranda %20 görünür */
  percent?: number[];
  /** Sonucu dosyaya kaydedilmemiş formüllerin sütunları; hücre boş okunur */
  uncalculated?: number[];
}
export interface Table { name: string; rows: TableRow[]; date1904?: boolean }

const MAX_UNZIPPED = 40 * 1024 * 1024;
export const MAX_ROWS = 20_000;
const MAX_COLUMNS = 200;
export interface XlsxMessages { tooLarge: string; notWorkbook: string }
const MESSAGES: XlsxMessages = {
  tooLarge: 'Excel dosyası çok büyük. Daha kısa bir tarih aralığıyla dışa aktarın.',
  notWorkbook: 'Bu dosya bir Excel (.xlsx) çalışma kitabı değil.',
};

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel seri numarası -> gün ve dakika. */
export function fromSerial(serial: number, date1904 = false): DateCell {
  const seconds = Math.round((serial + (date1904 ? 1462 : 0)) * 86_400);
  const days = Math.floor(seconds / 86_400);
  const d = new Date((days - 25_569) * 86_400_000);
  const minutes = Math.floor((seconds - days * 86_400) / 60);
  return {
    day: days >= 1 ? `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` : null,
    minutes: minutes || days < 1 ? minutes : null,
  };
}

type Node = Record<string, unknown>;
const list = (value: unknown): Node[] => (Array.isArray(value) ? value : value === undefined || value === '' ? [] : [value]) as Node[];
const child = (node: unknown, key: string): unknown => (node && typeof node === 'object' ? (node as Node)[key] : undefined);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

const parser = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, parseAttributeValue: false,
  trimValues: false, removeNSPrefix: true, processEntities: false,
});
const plain = (node: unknown): string => {
  if (typeof node === 'string') return decode(node);
  const text = child(node, '#text');
  return typeof text === 'string' ? decode(text) : '';
};
/** <si> / <is>: düz metin ya da biçimli parçalar (fonetik okunuşlar hariç). */
const richText = (node: unknown): string => {
  const runs = list(child(node, 'r'));
  return (runs.length ? runs.map((r) => plain(list(child(r, 't'))[0])) : list(child(node, 't')).map(plain)).join('');
};

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const isDateFormat = (code: string) =>
  !/^general$/i.test(code) && /[ymdhs]/i.test(code.replace(/"[^"]*"|\\.|_.|\*./g, '').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, ''));

type Kind = 'date' | 'percent' | null;
const isPercentFormat = (code: string) => code.replace(/"[^"]*"|\\.|_.|\*./g, '').includes('%');
function cellKinds(xml: Node): Kind[] {
  const sheet = child(xml, 'styleSheet');
  const custom = new Map(list(child(child(sheet, 'numFmts'), 'numFmt')).map((f) => [Number(f['@numFmtId']), decode(String(f['@formatCode'] ?? ''))]));
  return list(child(child(sheet, 'cellXfs'), 'xf')).map((xf) => {
    const id = Number(xf['@numFmtId'] ?? 0);
    const code = custom.get(id);
    if (code === undefined ? BUILTIN_DATES.has(id) : isDateFormat(code)) return 'date';
    return (code === undefined ? id === 9 || id === 10 : isPercentFormat(code)) ? 'percent' : null;
  });
}

function columnIndex(ref: string): number {
  let index = 0;
  for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? '') index = index * 26 + c.charCodeAt(0) - 64;
  return index - 1;
}

function readCell(node: Node, shared: string[], kinds: Kind[], date1904: boolean): Cell {
  const type = node['@t'];
  if (type === 'inlineStr') return richText(node.is);
  const raw = plain(list(node.v)[0]);
  if (type === 's') return shared[Number(raw)] ?? '';
  if (type === 'd') {
    const [day, time] = raw.split('T');
    return { day: day || null, minutes: time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : null };
  }
  if (type === 'str' || type === 'e' || type === 'b') return raw;
  if (raw.trim() === '') return '';
  const number = Number(raw);
  if (!Number.isFinite(number)) return raw;
  return kinds[Number(node['@s'] ?? 0)] === 'date' && number >= 0 && number < 2_958_466 ? fromSerial(number, date1904) : number;
}

/** Büyük dosyada arayüz donmasın diye satırlar bu kadarlık parçalarla çözülür. */
const CHUNK = 200;
/** `box` içindeki `item` öğelerini parça parça verir; `ratio` metnin ne kadarının işlendiğidir. */
function* elements(text: string, box: string, item: string): Generator<{ items: Node[]; ratio: number }, void, void> {
  const parse = (xml: string): Node => {
    try {
      return parser.parse(xml) as Node;
    } catch {
      throw new AppError('Excel dosyasının içeriği okunamadı.');
    }
  };
  const open = new RegExp(`<(?:[\\w.-]+:)?${box}(?:\\s[^>]*)?>`).exec(text);
  // Açıklama ve CDATA içinde kapanış etiketi geçebilir; o dosya tek parça çözülür.
  if (!open || open[0].endsWith('/>') || /<!--|<!\[CDATA\[/.test(text)) {
    const root = parse(text);
    const parent = child(root, box) ?? child(child(root, 'worksheet'), box);
    return yield { items: list(child(parent, item)), ratio: 1 };
  }
  const close = new RegExp(`</(?:[\\w.-]+:)?${item}\\s*>`, 'g');
  let start = open.index + open[0].length;
  close.lastIndex = start;
  for (let n = 1; close.exec(text); n++) {
    if (n % CHUNK) continue;
    yield { items: list(child(child(parse(`<x>${text.slice(start, close.lastIndex)}</x>`), 'x'), item)), ratio: close.lastIndex / text.length };
    start = close.lastIndex;
  }
  const end = text.slice(start).search(new RegExp(`</(?:[\\w.-]+:)?${box}\\s*>`));
  yield { items: list(child(child(parse(`<x>${text.slice(start, end < 0 ? undefined : start + end)}</x>`), 'x'), item)), ratio: 1 };
}

/** Bazı Windows programları arşivde \ ayracı kullanır. */
const entryPath = (name: string) => name.replace(/\\/g, '/').replace(/^\//, '');

/** .xlsx dosyasındaki görünür sayfaları okur. Formüllerin kayıtlı sonucu kullanılır. */
export const readXlsx = (bytes: Uint8Array): Table[] => finish(xlsxSteps(bytes));
export function* xlsxSteps(bytes: Uint8Array, messages: XlsxMessages = MESSAGES): Steps<Table[]> {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(entryPath(file.name))) return false;
        total += file.originalSize;
        if (total > MAX_UNZIPPED) throw new AppError(messages.tooLarge);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('Excel dosyası açılamadı. Dosya bozuk veya şifreli olabilir.');
  }
  const byPath = new Map(Object.entries(files).map(([name, data]) => [entryPath(name).toLowerCase(), data]));
  const xml = (path: string): Node | null => {
    const data = byPath.get(path.toLowerCase());
    if (!data) return null;
    try {
      return parser.parse(strFromU8(data)) as Node;
    } catch {
      throw new AppError('Excel dosyasının içeriği okunamadı.');
    }
  };

  const workbook = child(xml('xl/workbook.xml'), 'workbook');
  if (!workbook) throw new AppError(messages.notWorkbook);
  const date1904 = ['1', 'true'].includes(String(child(list(child(workbook, 'workbookPr'))[0], '@date1904')));
  const targets = new Map(list(child(child(xml('xl/_rels/workbook.xml.rels'), 'Relationships'), 'Relationship')).map((r) => [String(r['@Id']), String(r['@Target'])]));
  const source = (path: string): string | null => {
    const data = byPath.get(path.toLowerCase());
    return data ? strFromU8(data) : null;
  };
  yield 0.1;
  const shared: string[] = [];
  for (const { items, ratio } of elements(source('xl/sharedStrings.xml') ?? '', 'sst', 'si')) {
    for (const item of items) shared.push(richText(item));
    yield 0.1 + ratio * 0.2;
  }
  const kinds = cellKinds(xml('xl/styles.xml') ?? {});

  const tables: Table[] = [];
  const sheets = list(child(child(workbook, 'sheets'), 'sheet'));
  for (const [index, sheet] of sheets.entries()) {
    if (sheet['@state'] && sheet['@state'] !== 'visible') continue;
    const target = targets.get(String(sheet['@id'])) ?? `worksheets/sheet${index + 1}.xml`;
    const text = source(target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
    if (text === null) continue;
    const rows: TableRow[] = [];
    let line = 0;
    for (const { items, ratio } of elements(text, 'sheetData', 'row')) {
      for (const row of items) {
        line = Number(row['@r']) || line + 1;
        const cells: Cell[] = [];
        const percent: number[] = [];
        const uncalculated: number[] = [];
        let next = 0;
        for (const node of list(row.c)) {
          const at = node['@r'] ? columnIndex(String(node['@r'])) : next;
          next = at + 1;
          if (at < 0 || at >= MAX_COLUMNS) continue;
          while (cells.length < at) cells.push('');
          cells[at] = readCell(node, shared, kinds, date1904);
          if (typeof cells[at] === 'number' && kinds[Number(node['@s'] ?? 0)] === 'percent') percent.push(at);
          if (cells[at] === '' && node.f !== undefined && plain(list(node.v)[0]) === '' && node['@t'] !== 'str') uncalculated.push(at);
        }
        if (cells.some((c) => typeof c !== 'string' || c.trim())) {
          rows.push({ line, cells, ...(percent.length ? { percent } : null), ...(uncalculated.length ? { uncalculated } : null) });
        }
        if (rows.length > MAX_ROWS) throw new AppError(`"${decode(String(sheet['@name']))}" sayfasında ${MAX_ROWS} satırdan fazla veri var. Dosyayı bölerek aktarın.`);
      }
      yield 0.3 + (0.7 * (index + ratio)) / sheets.length;
    }
    tables.push({ name: decode(String(sheet['@name'] ?? `Sayfa ${index + 1}`)), rows, date1904 });
  }
  if (!tables.some((t) => t.rows.length)) throw new AppError('Excel dosyasında veri bulunamadı.');
  return tables;
}
