import type { Href } from 'expo-router';

import type { CellType, CellValue, DocTable, ExportDoc, Stat } from '@/lib/export/types';
import type { Tone } from '@/theme';
import type { ChartPoint, IconName } from '@/ui';

export interface RowView { key: string; title: string; subtitle?: string; value?: string; tone?: Tone; href?: Href }
/** Ekrandaki liste ile dışa aktarılan tablo aynı satırlardan üretilir. */
export interface ReportTable extends DocTable { view: RowView[]; emptyText?: string }
/** İkonlu olanlar kart, diğerleri satır olarak gösterilir. */
export interface ReportStat extends Stat { icon?: IconName; tone?: Tone }
export type ReportChart =
  | { kind: 'trend'; title: string; type: 'bar' | 'line'; label: string; secondary?: string; points: ChartPoint[]; /** Verilirse seri tutar değil, adettir */ format?: (value: number) => string; formatAxis?: (value: number) => string }
  | { kind: 'share'; title: string; format?: (value: number) => string; items: { key: string; label: string; value: number; color?: string; hint?: string }[] };

export interface ReportResult {
  doc: Omit<ExportDoc, 'stats' | 'tables'> & { stats: ReportStat[]; tables: ReportTable[] };
  charts: ReportChart[];
  /** Dönemde hiç kayıt yoksa liste yerine gösterilir. */
  empty?: { title: string; message: string };
}

interface TableColumn<T> { label: string; type: CellType; get: (item: T) => CellValue; /** Alt toplam satırındaki değer */ total?: CellValue }
export function table<T>(input: {
  title: string; items: T[]; columns: TableColumn<T>[]; view: (item: T) => RowView; note?: string; emptyText?: string;
}): ReportTable {
  const { title, items, columns, note, emptyText } = input;
  return {
    title, note, emptyText,
    columns: columns.map(({ label, type }) => ({ label, type })),
    rows: items.map((item) => columns.map((c) => c.get(item))),
    total: items.length && columns.some((c) => c.total !== undefined) ? columns.map((c) => c.total ?? null) : undefined,
    view: items.map(input.view),
  };
}
export const sumOf = <T>(items: T[], pick: (item: T) => number) => items.reduce((t, i) => t + pick(i), 0);
