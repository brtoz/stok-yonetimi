import { formatDateTime, formatDayShort, isDay } from '@/lib/dates';
import { formatMoney, formatPercent, formatQty } from '@/lib/numbers';

import type { CellType, CellValue, ExportDoc } from './types';

/** Ekranda ve PDF'te gösterilen metin */
export function formatCell(type: CellType, value: CellValue): string {
  if (value === null) return '—';
  if (typeof value === 'string') return type === 'day' && isDay(value) ? formatDayShort(value) : value;
  switch (type) {
    case 'money': return formatMoney(value);
    case 'qty': return formatQty(value);
    case 'percent': return formatPercent(value);
    case 'time': return formatDateTime(value);
    case 'int': return formatQty(value * 1000);
    default: return String(value);
  }
}

/** Her dışa aktarımın başında yer alan kapsam bilgisi */
export const metaRows = (doc: ExportDoc): [string, string][] => [
  ['Rapor', doc.title],
  ...(doc.businessName ? [['İşletme', doc.businessName] as [string, string]] : []),
  ['Dönem', doc.range],
  ...(doc.branch ? [['Şube', doc.branch] as [string, string]] : []),
  ['Oluşturulma', formatDateTime(doc.createdAt)],
  ['Saat dilimi', doc.timeZone],
  ['Hesap yöntemi', doc.methodNote],
  ...doc.notes.map((n) => ['Not', n] as [string, string]),
];
