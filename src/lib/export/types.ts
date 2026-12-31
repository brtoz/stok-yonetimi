import type { Day } from '@/lib/dates';

/** money: kuruş, qty: binde bir, percent: 0–100, day: 'YYYY-MM-DD', time: epoch ms */
export type CellType = 'text' | 'int' | 'money' | 'qty' | 'percent' | 'day' | 'time';
export type CellValue = string | number | null;
export interface Column { label: string; type: CellType }
export interface Stat { label: string; type: CellType; value: CellValue }
export interface DocTable {
  title: string;
  columns: Column[];
  rows: CellValue[][];
  /** Alt toplam satırı; sütun sayısıyla aynı uzunlukta */
  total?: CellValue[];
  note?: string;
}
/** Dışa aktarılan raporun biçimden bağımsız hâli. PDF, Excel ve CSV aynı yapıdan üretilir. */
export interface ExportDoc {
  title: string;
  businessName: string;
  /** Kapsanan dönem: "31 Aralık 2026" */
  range: string;
  /** Yalnızca birden fazla şube varken: şube adı ya da "Tüm şubeler" */
  branch?: string;
  createdAt: number;
  timeZone: string;
  methodNote: string;
  notes: string[];
  stats: Stat[];
  tables: DocTable[];
  /** Uzantısız dosya adı */
  fileName: string;
}

export const isNumeric = (type: CellType) => type === 'int' || type === 'money' || type === 'qty' || type === 'percent';
export const dayParts = (day: Day) => day.split('-').map(Number) as [number, number, number];
/** Para sütunlarının birimi başlıkta yazar; hücreler salt sayıdır. */
export const headerText = (c: Column) => (c.type === 'money' ? `${c.label} (₺)` : c.type === 'percent' ? `${c.label} (%)` : c.label);
/** XML 1.0'da geçersiz denetim karakterlerini ve eşsiz vekil karakterleri atar. */
export const stripControl = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
