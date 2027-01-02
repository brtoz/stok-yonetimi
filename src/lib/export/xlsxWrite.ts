import { strToU8, zipSync } from 'fflate';

import { isDay } from '@/lib/dates';

import { metaRows } from './format';
import { dayParts, headerText, stripControl, type CellType, type CellValue, type ExportDoc } from './types';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';

export const escapeXml = (text: string) =>
  stripControl(text)
    // Excel "_x000D_" yazımını denetim karakteri sayar; metin olarak kalması için kaçırılır.
    .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
    .replace(/\r\n?/g, '\n')
    .replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** Excel kuralları: en çok 31 karakter, []:*?/\ yok, büyük/küçük harf ayırmadan benzersiz. */
export function sheetNames(titles: string[]): string[] {
  const used = new Set<string>();
  return titles.map((title) => {
    const base = stripControl(title).replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '') || 'Sayfa';
    let name = base.slice(0, 31).trim();
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - ` ${n}`.length).trim()} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

// cellXfs sırası; +BOLD aynı biçimin kalın hâlidir.
const FORMATS: CellType[] = ['text', 'int', 'money', 'qty', 'percent', 'day', 'time'];
const BOLD = FORMATS.length;
const HEADER = BOLD * 2;
const TITLE = HEADER + 1;
const WRAP = HEADER + 2;
/** Rapor dışı sayfaların (ürün listesi, şablon) biçimleri */
const PLAIN = { text: WRAP + 1, percent: WRAP + 2, percent2: WRAP + 3, number: 0, money: FORMATS.indexOf('money'), day: FORMATS.indexOf('day'), wrap: WRAP } as const;
const NUM_FMT: Record<CellType, number> = { text: 0, int: 3, money: 4, qty: 0, percent: 165, day: 166, time: 167 };
const STYLES = `${HEAD}<styleSheet xmlns="${MAIN}">
<numFmts count="3"><numFmt numFmtId="165" formatCode="0.0%"/><numFmt numFmtId="166" formatCode="dd\\.mm\\.yyyy"/><numFmt numFmtId="167" formatCode="dd\\.mm\\.yyyy\\ hh:mm"/></numFmts>
<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="15"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF315CEB"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${WRAP + 4}">${[0, 1].map((font) => FORMATS.map((f) => `<xf numFmtId="${NUM_FMT[f]}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>`).join('')).join('')}<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>${[49, 9, 10].map((f) => `<xf numFmtId="${f}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const EPOCH = Date.UTC(1899, 11, 30);
const daySerial = (day: string) => {
  const [y, m, d] = dayParts(day);
  return Math.round((Date.UTC(y, m - 1, d) - EPOCH) / 864e5);
};
/** Yerel saatle görünür; Excel'de saat dilimi kavramı yoktur. */
const timeSerial = (at: number) => {
  const d = new Date(at);
  return (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) - EPOCH) / 864e5;
};
const SCALE: Partial<Record<CellType, number>> = { money: 100, qty: 1000, percent: 100 };

const textCell = (ref: string, text: string, style: number) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text.slice(0, 32_000))}</t></is></c>`;
function cell(ref: string, type: CellType, value: CellValue, bold = false): string {
  if (value === null) return '';
  const style = FORMATS.indexOf(type) + (bold ? BOLD : 0);
  if (typeof value === 'string') {
    return type === 'day' && isDay(value) ? `<c r="${ref}" s="${style}"><v>${daySerial(value)}</v></c>` : textCell(ref, value, bold ? BOLD : 0);
  }
  if (!Number.isFinite(value)) return '';
  const number = type === 'time' ? timeSerial(value) : value / (SCALE[type] ?? 1);
  return `<c r="${ref}" s="${style}"><v>${number}</v></c>`;
}

const row = (index: number, cells: string[]) => `<row r="${index}">${cells.join('')}</row>`;
const sheet = (body: { widths: number[]; styles?: number[]; rows: string[]; frozen?: boolean; filter?: string }) =>
  `${HEAD}<worksheet xmlns="${MAIN}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0">${body.frozen ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>` +
  `<cols>${body.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${body.styles?.[i] ? ` style="${body.styles[i]}"` : ''}/>`).join('')}</cols>` +
  `<sheetData>${body.rows.join('')}</sheetData>${body.filter ? `<autoFilter ref="${body.filter}"/>` : ''}<pageSetup paperSize="9" orientation="landscape" fitToHeight="0"/></worksheet>`;

function summarySheet(doc: ExportDoc): string {
  const rows: string[] = [row(1, [textCell('A1', doc.title, TITLE)])];
  let r = 3;
  for (const [label, value] of metaRows(doc).slice(1)) {
    rows.push(row(r, [textCell(`A${r}`, label, BOLD), textCell(`B${r}`, value, WRAP)]));
    r++;
  }
  if (doc.stats.length) {
    r++;
    rows.push(row(r, [textCell(`A${r}`, 'Özet', HEADER), textCell(`B${r}`, 'Değer', HEADER)]));
    for (const s of doc.stats) {
      r++;
      rows.push(row(r, [textCell(`A${r}`, headerText(s), 0), cell(`B${r}`, s.type, s.value)]));
    }
  }
  return sheet({ widths: [32, 60], rows });
}

function tableSheet({ columns, rows, total, note }: ExportDoc['tables'][number]): string {
  const lines = [row(1, columns.map((c, i) => textCell(`${columnName(i)}1`, c.type === 'percent' ? c.label : headerText(c), HEADER)))];
  const add = (cells: CellValue[], bold: boolean) => {
    const r = lines.length + 1;
    lines.push(row(r, cells.map((v, i) => cell(`${columnName(i)}${r}`, columns[i].type, v, bold))));
  };
  rows.forEach((cells) => add(cells, false));
  const filter = rows.length ? `A1:${columnName(columns.length - 1)}${rows.length + 1}` : undefined;
  if (total) add(total, true);
  if (note) {
    const r = lines.length + 2;
    lines.push(row(r, [textCell(`A${r}`, note, 0)]));
  }
  const widths = columns.map((c, i) => {
    if (c.type !== 'text') return Math.max(14, headerText(c).length + 4);
    return Math.min(50, Math.max(c.label.length + 4, ...rows.slice(0, 200).map((cells) => String(cells[i] ?? '').length + 2)));
  });
  return sheet({ widths, rows: lines, frozen: true, filter });
}

/** Özet sayfası + her tablo için bir sayfa. Metinler inlineStr'dir; hiçbir hücre formül olamaz. */
export const toXlsx = (doc: ExportDoc): Uint8Array =>
  workbook(doc.title, doc.createdAt, ['Özet', ...doc.tables.map((t) => t.title)], [summarySheet(doc), ...doc.tables.map(tableSheet)]);

export type PlainStyle = Exclude<keyof typeof PLAIN, 'percent2'>;
/** Sayılar olduğu gibi yazılır (12.5 = 12,50); `text` sütunu Excel'de de metin kalır, uzun barkod bozulmaz. */
export type PlainCell = string | null | { value: number; style: PlainStyle } | { day: string };
export interface PlainSheet {
  title: string;
  columns: { label: string; width: number; style: PlainStyle }[];
  rows: PlainCell[][];
}
export function toPlainXlsx(title: string, sheets: PlainSheet[], createdAt = Date.now()): Uint8Array {
  return workbook(title, createdAt, sheets.map((s) => s.title), sheets.map(({ columns, rows }) => sheet({
    widths: columns.map((c) => c.width), styles: columns.map((c) => PLAIN[c.style]), frozen: true,
    rows: [
      row(1, columns.map((c, i) => textCell(`${columnName(i)}1`, c.label, HEADER))),
      ...rows.map((cells, r) => row(r + 2, cells.map((value, i) => {
        const ref = `${columnName(i)}${r + 2}`;
        if (value === null || value === '') return '';
        if (typeof value === 'string') return textCell(ref, value, columns[i].style === 'wrap' ? WRAP : PLAIN.text);
        if ('day' in value) return `<c r="${ref}" s="${PLAIN.day}"><v>${daySerial(value.day)}</v></c>`;
        const style = value.style === 'percent' && !Number.isInteger(Math.round(value.value * 1e6) / 1e4) ? 'percent2' : value.style;
        return Number.isFinite(value.value) ? `<c r="${ref}" s="${PLAIN[style]}"><v>${value.value}</v></c>` : '';
      }))),
    ],
  })));
}

function workbook(title: string, createdAt: number, titles: string[], sheets: string[]): Uint8Array {
  const names = sheetNames(titles);
  const created = new Date(createdAt).toISOString().replace(/\.\d+Z/, 'Z');
  const files: Record<string, string> = {
    '[Content_Types].xml': `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    'docProps/core.xml': `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`,
    'xl/workbook.xml': `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${HEAD}<Relationships xmlns="${PKG}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
  };
  sheets.forEach((xml, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = xml; });
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])));
}
