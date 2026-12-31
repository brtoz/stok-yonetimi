import { XMLParser } from 'fast-xml-parser';
import { strFromU8, unzipSync } from 'fflate';

import { AppError } from './errors';

/** Tarih/saat biçimli hücre. Yalnız saat tutan hücrede `day`, yalnız tarih tutan hücrede `minutes` null olur. */
export interface DateCell { day: string | null; minutes: number | null }
export type Cell = string | number | DateCell;
export interface TableRow { line: number; cells: Cell[] }
export interface Table { name: string; rows: TableRow[]; date1904?: boolean }

const MAX_UNZIPPED = 40 * 1024 * 1024;
export const MAX_ROWS = 20_000;
const MAX_COLUMNS = 200;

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

function dateStyles(xml: Node): boolean[] {
  const sheet = child(xml, 'styleSheet');
  const custom = new Map(list(child(child(sheet, 'numFmts'), 'numFmt')).map((f) => [Number(f['@numFmtId']), decode(String(f['@formatCode'] ?? ''))]));
  return list(child(child(sheet, 'cellXfs'), 'xf')).map((xf) => {
    const id = Number(xf['@numFmtId'] ?? 0);
    const code = custom.get(id);
    return code === undefined ? BUILTIN_DATES.has(id) : isDateFormat(code);
  });
}

function columnIndex(ref: string): number {
  let index = 0;
  for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? '') index = index * 26 + c.charCodeAt(0) - 64;
  return index - 1;
}

function readCell(node: Node, shared: string[], dates: boolean[], date1904: boolean): Cell {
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
  return dates[Number(node['@s'] ?? 0)] && number >= 0 && number < 2_958_466 ? fromSerial(number, date1904) : number;
}

/** .xlsx dosyasındaki görünür sayfaları okur. Formüllerin kayıtlı sonucu kullanılır. */
export function readXlsx(bytes: Uint8Array): Table[] {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(file.name.replace(/^\//, ''))) return false;
        total += file.originalSize;
        if (total > MAX_UNZIPPED) throw new AppError('Excel dosyası çok büyük. Daha kısa bir tarih aralığıyla dışa aktarın.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('Excel dosyası açılamadı. Dosya bozuk veya şifreli olabilir.');
  }
  const byPath = new Map(Object.entries(files).map(([name, data]) => [name.replace(/^\//, '').toLowerCase(), data]));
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
  if (!workbook) throw new AppError('Bu dosya bir Excel (.xlsx) çalışma kitabı değil.');
  const date1904 = ['1', 'true'].includes(String(child(list(child(workbook, 'workbookPr'))[0], '@date1904')));
  const targets = new Map(list(child(child(xml('xl/_rels/workbook.xml.rels'), 'Relationships'), 'Relationship')).map((r) => [String(r['@Id']), String(r['@Target'])]));
  const shared = list(child(child(xml('xl/sharedStrings.xml'), 'sst'), 'si')).map(richText);
  const dates = dateStyles(xml('xl/styles.xml') ?? {});

  const tables: Table[] = [];
  for (const [index, sheet] of list(child(child(workbook, 'sheets'), 'sheet')).entries()) {
    if (sheet['@state'] && sheet['@state'] !== 'visible') continue;
    const target = targets.get(String(sheet['@id'])) ?? `worksheets/sheet${index + 1}.xml`;
    const root = xml(target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);
    if (!root) continue;
    const rows: TableRow[] = [];
    let line = 0;
    for (const row of list(child(child(child(root, 'worksheet'), 'sheetData'), 'row'))) {
      line = Number(row['@r']) || line + 1;
      const cells: Cell[] = [];
      let next = 0;
      for (const node of list(row.c)) {
        const at = node['@r'] ? columnIndex(String(node['@r'])) : next;
        next = at + 1;
        if (at < 0 || at >= MAX_COLUMNS) continue;
        while (cells.length < at) cells.push('');
        cells[at] = readCell(node, shared, dates, date1904);
      }
      if (cells.some((c) => typeof c !== 'string' || c.trim())) rows.push({ line, cells });
      if (rows.length > MAX_ROWS) throw new AppError(`"${decode(String(sheet['@name']))}" sayfasında ${MAX_ROWS} satırdan fazla veri var. Dosyayı bölerek aktarın.`);
    }
    tables.push({ name: decode(String(sheet['@name'] ?? `Sayfa ${index + 1}`)), rows, date1904 });
  }
  if (!tables.some((t) => t.rows.length)) throw new AppError('Excel dosyasında veri bulunamadı.');
  return tables;
}
