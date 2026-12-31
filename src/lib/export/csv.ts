import { formatDateTime, formatDayShort, isDay } from '@/lib/dates';

import { metaRows } from './format';
import { headerText, stripControl, type CellType, type CellValue, type ExportDoc } from './types';

const quote = (text: string) => (/[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

/** Metin hücresi. Formül gibi başlayan metnin başına ' konur; tablo programı onu çalıştırmaz. */
export function csvText(value: string): string {
  const text = stripControl(value);
  return quote(/^\s*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]|^[\t\r\n]/.test(text) ? `'${text}` : text);
}

/** Tam sayıyı bölmeden, basamak kaydırarak Türkçe ondalık yazar: -1250, 2 -> "-12,50" */
function decimal(value: number, digits: number): string {
  const abs = String(Math.abs(Math.round(value))).padStart(digits + 1, '0');
  return `${value < 0 ? '-' : ''}${abs.slice(0, -digits)},${abs.slice(-digits)}`;
}

export function csvCell(type: CellType, value: CellValue): string {
  if (value === null) return '';
  if (typeof value === 'string') return type === 'day' && isDay(value) ? formatDayShort(value) : csvText(value);
  switch (type) {
    case 'money': return decimal(value, 2);
    case 'qty': return decimal(value, 3).replace(/,?0+$/, '');
    case 'percent': return Number.isFinite(value) ? decimal(value * 100, 2) : '';
    case 'time': return formatDateTime(value);
    default: return String(value);
  }
}

/** UTF-8 BOM, ';' ayırıcı, CRLF: Türkçe Excel'de çift tıklayınca sütunlara doğru ayrılır. */
export function toCsv(doc: ExportDoc): string {
  const lines: string[] = metaRows(doc).map(([label, value]) => `${csvText(label)};${csvText(value)}`);
  const add = (title: string, rows: string[]) => lines.push('', csvText(title), ...rows);
  if (doc.stats.length) add('Özet', doc.stats.map((s) => `${csvText(headerText(s))};${csvCell(s.type, s.value)}`));
  for (const t of doc.tables) {
    const row = (cells: CellValue[]) => cells.map((v, i) => csvCell(t.columns[i].type, v)).join(';');
    add(t.title, [
      t.columns.map((c) => csvText(headerText(c))).join(';'), ...t.rows.map(row), ...(t.total ? [row(t.total)] : []), ...(t.note ? [csvText(t.note)] : []),
    ]);
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
