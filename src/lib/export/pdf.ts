import { formatCell, metaRows } from './format';
import { headerText, isNumeric, stripControl, type CellType, type CellValue, type ExportDoc } from './types';

export const escapeHtml = (text: string) =>
  stripControl(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const CSS = `
@page { size: A4; margin: 32px 28px; }
* { box-sizing: border-box; }
body { margin: 0; font-family: Roboto, -apple-system, 'Helvetica Neue', Arial, sans-serif; font-size: 10px; color: #111827; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
h1 { font-size: 19px; margin: 0 0 8px; }
h2 { font-size: 13px; margin: 18px 0 6px; page-break-after: avoid; }
table { width: 100%; border-collapse: collapse; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; }
th { background: #315CEB; color: #fff; text-align: left; font-weight: 600; }
th, td { padding: 5px 6px; vertical-align: top; overflow-wrap: break-word; }
td { border-bottom: 1px solid #E5E7EB; }
.n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
th.n { white-space: normal; }
.total { page-break-before: avoid; }
.total td { font-weight: 700; background: #F5F7FB; }
.meta td { border: 0; padding: 2px 6px 2px 0; color: #4B5563; }
.meta td:first-child { width: 100px; white-space: nowrap; font-weight: 600; color: #111827; }
.note, .none { color: #6B7280; margin: 6px 0; }`;

/** Tablo başlığı birimi yazdığı için hücrelerde ₺ ve % tekrarlanmaz. */
const plain = (type: CellType, value: CellValue) => formatCell(type, value).replace(/[₺%]/g, isNumeric(type) ? '' : '$&');

export function toHtml(doc: ExportDoc): string {
  const meta = metaRows(doc).slice(1).map(([l, v]) => `<tr><td>${escapeHtml(l)}</td><td>${escapeHtml(v)}</td></tr>`).join('');
  const stats = doc.stats.map((s) => `<tr><td>${escapeHtml(s.label)}</td><td class="n">${escapeHtml(formatCell(s.type, s.value))}</td></tr>`).join('');
  const tables = doc.tables.map((t) => {
    const cls = t.columns.map((c) => (isNumeric(c.type) ? ' class="n"' : ''));
    const cells = (values: CellValue[], blank = '—') =>
      values.map((v, i) => `<td${cls[i]}>${v === null ? blank : escapeHtml(plain(t.columns[i].type, v))}</td>`).join('');
    return `<h2>${escapeHtml(t.title)}</h2>${t.rows.length
      ? `<table><thead><tr>${t.columns.map((c, i) => `<th${cls[i]}>${escapeHtml(headerText(c))}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${cells(r)}</tr>`).join('')}${t.total ? `<tr class="total">${cells(t.total, '')}</tr>` : ''}</tbody></table>`
      : '<p class="none">Bu dönemde kayıt yok.</p>'}${t.note ? `<p class="note">${escapeHtml(t.note)}</p>` : ''}`;
  }).join('');
  return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>${escapeHtml(doc.fileName)}</title><style>${CSS}</style></head><body><h1>${escapeHtml(doc.title)}</h1><table class="meta"><tbody>${meta}</tbody></table>${stats ? `<h2>Özet</h2><table><tbody>${stats}</tbody></table>` : ''}${tables}</body></html>`;
}
