import { strToU8, zipSync } from 'fflate';

import type { Db } from '@/db/types';
import { buildPlan, DEFAULT_OPTIONS, type ImportOptions, type ImportPlan, type PlanRow } from '@/features/import/plan';
import { bestTable, readProductFile, setupFor, type ImportFile } from '@/features/import/read';
import { importProducts, loadCatalog } from '@/features/import/service';
import type { Table } from '@/lib/xlsxRead';

/** Ham hücre: metin ortak metin tablosuna, { inline } satır içine yazılır. Biçimler: 1 tarih, 2 yüzde, 3 #,##0.00, 4 "₺", 5 özel yüzde */
export type RawCell = string | number | null | { inline: string } | { v: number; s: number } | { formula: string; v?: string | number } | { error: string } | { bool: boolean };
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const column = (i: number): string => (i < 26 ? '' : column(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

export function rawXlsx(sheets: { name: string; rows: RawCell[][]; merge?: string }[]): Uint8Array {
  const shared = new Map<string, number>();
  const cell = (c: RawCell, ref: string): string => {
    if (c === null) return '';
    if (typeof c === 'string') {
      if (!shared.has(c)) shared.set(c, shared.size);
      return `<c r="${ref}" t="s"><v>${shared.get(c)}</v></c>`;
    }
    if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`;
    if ('inline' in c) return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(c.inline)}</t></is></c>`;
    if ('s' in c) return `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
    if ('error' in c) return `<c r="${ref}" t="e"><v>${c.error}</v></c>`;
    if ('bool' in c) return `<c r="${ref}" t="b"><v>${c.bool ? 1 : 0}</v></c>`;
    return `<c r="${ref}"${typeof c.v === 'string' ? ' t="str"' : ''}><f>${esc(c.formula)}</f>${c.v === undefined ? '' : `<v>${esc(String(c.v))}</v>`}</c>`;
  };
  const files: Record<string, string> = {
    'xl/workbook.xml': `<workbook xmlns:r="r"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': '<styleSheet><numFmts count="3"><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy"/><numFmt numFmtId="165" formatCode="&quot;₺&quot;#,##0.00"/><numFmt numFmtId="166" formatCode="\\%0.0%"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="9"/><xf numFmtId="4"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>',
  };
  sheets.forEach((s, i) => {
    const rows = s.rows.map((cells, r) => `<row r="${r + 1}">${cells.map((c, k) => cell(c, `${column(k)}${r + 1}`)).join('')}</row>`).join('');
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData>${rows}</sheetData>${s.merge ? `<mergeCells><mergeCell ref="${s.merge}"/></mergeCells>` : ''}</worksheet>`;
  });
  files['xl/sharedStrings.xml'] = `<sst>${[...shared.keys()].map((t) => `<si><t xml:space="preserve">${esc(t)}</t></si>`).join('')}</sst>`;
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}
const CP1254: Record<string, number> = { İ: 0xdd, Ş: 0xde, ş: 0xfe, ğ: 0xf0, Ğ: 0xd0, ı: 0xfd, '₺': 0x3f };
export const cp1254 = (text: string) => new Uint8Array([...text].map((c) => CP1254[c] ?? c.charCodeAt(0)));

export interface Prepared { file: ImportFile; table: Table; options: ImportOptions; plan: ImportPlan; setup: ReturnType<typeof setupFor> }
export async function prepare(db: Db, input: Uint8Array | string | RawCell[][], patch: Partial<ImportOptions> = {}): Promise<Prepared> {
  const bytes = typeof input === 'string' ? strToU8(input) : Array.isArray(input) ? rawXlsx([{ name: 'Sayfa1', rows: input }]) : input;
  const file = await readProductFile(bytes);
  const table = file.tables[bestTable(file.tables)];
  const setup = setupFor(table);
  const options = { ...DEFAULT_OPTIONS, purchaseVat: setup.purchaseVat, saleVat: setup.saleVat, today: '2026-12-31', ...patch };
  return { file, table, setup, options, plan: await buildPlan(table, setup.layout, options, await loadCatalog(db)) };
}
export const write = (db: Db, p: Prepared) => importProducts(db, { table: p.table, layout: p.setup.layout, options: p.options, plan: p.plan });
export async function run(db: Db, input: Uint8Array | string | RawCell[][], patch: Partial<ImportOptions> = {}) {
  const prepared = await prepare(db, input, patch);
  return { ...prepared, result: await write(db, prepared) };
}
export const texts = (row: PlanRow) => row.messages.map((m) => m.text).join(' ');
export const shortRows = (plan: ImportPlan) => plan.rows.map((r) => [r.line, r.status]);
