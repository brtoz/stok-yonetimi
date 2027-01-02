import { AppError } from '@/lib/errors';
import { runSteps, type Job } from '@/lib/steps';
import { cellText, columnCount, tableSteps, type FileMessages } from '@/lib/tableFile';
import type { Cell, Table } from '@/lib/xlsxRead';
import type { SavedImport } from '@/services/settings';

import { columnOf, guessMapping, headerKey, headerVat, IMPORT_FIELDS, mappedFields, type Mapping, type VatMode } from './fields';
import { shownCell } from './values';

const SAVE_AS = 'Excel’de açın, Farklı kaydet’ten “Excel Çalışma Kitabı (.xlsx)” seçip yeni dosyayı aktarın.';
const MESSAGES: FileMessages = {
  xlsx: {
    tooLarge: 'Excel dosyası çok büyük. Resimleri ve ürün listesi dışındaki sayfaları silin ya da listeyi bölerek aktarın.',
    notWorkbook: `Bu dosya .xlsx biçiminde değil. ${SAVE_AS}`,
  },
  legacy: `Eski Excel dosyası (.xls) okunamıyor. ${SAVE_AS}`,
  encrypted: 'Dosya parola korumalı. Excel’de açın, Dosya > Bilgi > Çalışma Kitabını Koru bölümünden parolayı kaldırıp .xlsx olarak kaydedin.',
  pdf: 'PDF dosyasından ürün aktarılamaz. Listeyi programınızdan Excel (.xlsx) ya da CSV olarak alın.',
  unknown: 'Dosya türü tanınmadı. Excel (.xlsx) veya CSV dosyası seçin.',
  html: `Uzantısı ne olursa olsun bu dosya bir web sayfası. ${SAVE_AS}`,
};

export interface ImportFile { source: 'xlsx' | 'csv'; tables: Table[] }
export interface Layout {
  /** Başlığın `rows` içindeki sırası; başlık yoksa null */
  header: number | null;
  mapping: Mapping;
}

/** Excel'in `_x000D_` biçiminde sakladığı karakterleri çözer. */
const unescapeExcel = (text: string) => (text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text);

/** CSV'de tablo programlarının metin zorlamaları: ="869..." ve '869... */
const unforce = (text: string) => text.replace(/^\s*="(.*)"\s*$/s, '$1').replace(/^\s*'/, '');

/** Kapanmamış tırnak, arkasındaki satırları tek hücreye toplar; ürünler sessizce kaybolmasın. */
function assertQuotes(table: Table): void {
  const count = columnCount(table);
  const pieces = Math.max(3, count - 1);
  for (const { line, cells } of table.rows) {
    const broken = cells.some((c) => {
      if (typeof c !== 'string' || !c.includes('\n')) return false;
      const lines = c.split('\n').slice(1);
      return lines.length > 20 || lines.some((l) => [';', '\t', ','].some((d) => l.split(d).length >= (count === 2 && d !== ',' ? 2 : pieces)));
    });
    if (broken) throw new AppError(`${line}. satırda kapanmamış bir tırnak işareti (") var, sonraki satırlar ayrılamıyor. Dosyada düzeltip yeniden seçin.`);
  }
}

export async function readProductFile(bytes: Uint8Array, job: Job = {}): Promise<ImportFile> {
  const { source, tables } = await runSteps(tableSteps(bytes, MESSAGES), job);
  const filled = tables.filter((t) => t.rows.length);
  if (source === 'csv') assertQuotes(filled[0]);
  const clean = source === 'csv' ? unforce : unescapeExcel;
  for (const table of filled) for (const row of table.rows) row.cells = row.cells.map((c) => (typeof c === 'string' ? clean(c) : c));
  if (filled.every((t) => columnCount(t) < 2 && findHeader(t) === null)) {
    throw new AppError('Dosyada sütunlara ayrılmış bir ürün listesi bulunamadı. Her ürünün bir satırda, bilgilerin ayrı sütunlarda olduğu bir Excel veya CSV dosyası seçin.');
  }
  return { source, tables: filled };
}

/** Başlık satırının sırası. Üstteki firma adı, tarih gibi satırlar atlanır. */
export function findHeader(table: Table): number | null {
  const single = columnCount(table) < 2;
  let best: { index: number; score: number } | null = null;
  for (const [index, row] of table.rows.slice(0, 40).entries()) {
    const mapping = guessMapping(row.cells);
    // Başlıkta sayı bulunmaz; "Adet" gibi değerler veri satırını başlık göstermesin.
    const score = mappedFields(mapping).length - row.cells.filter((c) => typeof c !== 'string').length;
    if (score > (best?.score ?? 0) && (score >= 2 || (single && mapping.name))) best = { index, score };
  }
  return best?.index ?? null;
}
export function detectLayout(table: Table): Layout {
  const header = findHeader(table);
  return { header, mapping: header === null ? {} : guessMapping(table.rows[header].cells) };
}
/** Ürün listesi olarak tanınan sayfalardan en dolusu; hiçbiri tanınmazsa en dolu sayfa. */
export function bestTable(tables: Table[]): number {
  const scores = tables.map((t) => (findHeader(t) === null ? 0 : 1e6) + t.rows.length);
  return scores.indexOf(Math.max(...scores));
}

const shorten = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);
export interface ColumnInfo { index: number; name: string; /** İlk dolu değerler */ sample: string }
export function columnsOf(table: Table, header: number | null): ColumnInfo[] {
  const names = header === null ? [] : table.rows[header].cells;
  const body = table.rows.slice(header === null ? 0 : header + 1, (header ?? 0) + 60);
  return Array.from({ length: columnCount(table) }, (_, index) => ({
    index,
    name: cellText(names[index]).replace(/\s+/g, ' ').trim() || `Sütun ${index + 1}`,
    sample: shorten(body.map((r) => shownCell(r, index)).filter(Boolean).slice(0, 3).join(', '), 80),
  }));
}

/* ---------- Son seçimlerin hatırlanması ---------- */

/** Aynı programdan alınan dosyaların başlıkları aynıdır; imza yalnızca onlardan hesaplanır. */
export function headerSignature(header: Cell[]): string {
  const text = header.map(headerKey).join('|').replace(/\|+$/, '');
  let a = 0x811c9dc5;
  let b = 0x1505;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = (Math.imul(b, 33) + text.charCodeAt(i)) >>> 0;
  }
  return `${a.toString(36)}-${b.toString(36)}-${text.length}`;
}

export interface Setup { layout: Layout; purchaseVat: VatMode; saleVat: VatMode; units: Record<string, string>; remembered: boolean }
const MAX_SAVED = 5;

/** Sayfanın başlangıç ayarları: aynı başlıklı dosyada son seçimler, yoksa başlıktan tahmin. */
export function setupFor(table: Table, saved: SavedImport[] = []): Setup {
  const layout = detectLayout(table);
  const cells = layout.header === null ? [] : table.rows[layout.header].cells;
  const last = layout.header === null ? undefined : saved.find((s) => s.signature === headerSignature(cells));
  if (last) {
    const count = Math.max(columnCount(table), cells.length);
    const mapping: Mapping = {};
    for (const field of IMPORT_FIELDS) {
      const columns = [last.columns[field] ?? []].flat().filter((c) => Number.isInteger(c) && c >= 0 && c < count);
      if (columns.length) mapping[field] = columns;
    }
    return { layout: { header: layout.header, mapping }, purchaseVat: last.purchaseVat, saleVat: last.saleVat, units: last.units, remembered: true };
  }
  const vat = (field: 'purchase' | 'sale'): VatMode => headerVat(cells[columnOf(layout.mapping, field) ?? -1]) ?? 'included';
  return { layout, purchaseVat: vat('purchase'), saleVat: vat('sale'), units: {}, remembered: false };
}
export function rememberSetup(table: Table, setup: Omit<Setup, 'remembered'>, saved: SavedImport[]): SavedImport[] {
  if (setup.layout.header === null) return saved;
  const signature = headerSignature(table.rows[setup.layout.header].cells);
  const columns = Object.fromEntries(mappedFields(setup.layout.mapping).map((f) => [f, setup.layout.mapping[f]!]));
  const units = Object.fromEntries(Object.entries(setup.units).slice(0, 40));
  return [{ signature, columns, purchaseVat: setup.purchaseVat, saleVat: setup.saleVat, units }, ...saved.filter((s) => s.signature !== signature)].slice(0, MAX_SAVED);
}
