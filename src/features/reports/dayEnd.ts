import { formatDateTime, formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import type { DayClosing, DayEndData } from '@/services/dayEnd';
import { METHOD_GROUP_LABELS, type MethodGroup } from '@/services/domain';

import { categoryChart, categoryTable, fileName, paymentTable, productTable, salesStats } from './load';
import { table, type ReportResult, type ReportTable } from './types';

export interface PosLine { key: string; label: string; app: number; pos: number; difference: number }
/** Yalnızca POS raporunun kapsadığı ödeme grupları karşılaştırılır. */
export function posLines(data: DayEndData): PosLine[] {
  const { pos, posDifference, summary } = data;
  if (!pos || posDifference === null) return [];
  const line = (key: MethodGroup): PosLine => ({ key, label: METHOD_GROUP_LABELS[key], app: summary.groups[key], pos: pos[key], difference: pos[key] - summary.groups[key] });
  if (!pos.coversAll) return [line('card')];
  const { cash, card, other } = summary.groups;
  const total = { key: 'total', label: 'Toplam', app: cash + card + other, pos: pos.total, difference: posDifference };
  // Raporda yöntemi belirsiz tutar varsa yöntem bazında fark hesaplanamaz.
  return pos.cash + pos.card + pos.other === pos.total ? [line('cash'), line('card'), line('other'), total] : [total];
}
export const differenceText = (difference: number) =>
  difference === 0 ? 'Fark yok' : `${formatMoney(Math.abs(difference))} ${difference > 0 ? 'fazla (POS yüksek)' : 'eksik (POS düşük)'}`;

/** Bitiş anı dahil değildir; gece yarısına kadar demektir. */
export const coverage = (data: Pick<DayEndData, 'rangeStart' | 'rangeEnd'>) => `${formatDateTime(data.rangeStart)} – ${formatDateTime(data.rangeEnd)}`;

export function dayEndReport(data: DayEndData, info: { businessName: string; closing?: DayClosing; createdAt: number }): ReportResult {
  const lines = posLines(data);
  const { closing } = info;
  const partial = info.createdAt < data.rangeEnd;
  const posTable: ReportTable = table({
    title: 'POS karşılaştırması',
    items: lines,
    columns: [
      { label: 'Ödeme', type: 'text', get: (l) => l.label },
      { label: 'Uygulama', type: 'money', get: (l) => l.app },
      { label: 'POS', type: 'money', get: (l) => l.pos },
      { label: 'Fark', type: 'money', get: (l) => l.difference },
    ],
    note: !data.pos ? undefined : data.pos.coversAll ? 'Fark = POS − uygulama.' : 'Yüklenen POS raporu yalnızca kartı kapsar; nakit ve diğer tahsilat karşılaştırılmadı. Fark = POS − uygulama.',
    emptyText: 'Bu gün için POS raporu yüklenmemiş.',
    view: (l) => ({
      key: l.key, title: l.label, subtitle: `Uygulama ${formatMoney(l.app)} · POS ${formatMoney(l.pos)}`,
      value: l.difference === 0 ? 'Fark yok' : formatMoney(l.difference), tone: l.difference === 0 ? 'success' : 'danger',
    }),
  });
  return {
    charts: categoryChart(data.categories),
    doc: {
      title: 'Gün sonu raporu',
      businessName: info.businessName,
      range: `${formatDay(data.day)} (${coverage(data)})`,
      createdAt: info.createdAt,
      timeZone: data.timeZone,
      methodNote: data.method,
      notes: [
        closing ? `Arşiv kaydı, revizyon ${closing.revision}.` : 'Canlı rakamlar; arşivlenmiş bir kayıt değildir.',
        ...(partial ? [`Gün bitmeden alındı; ${formatDateTime(info.createdAt)} sonrasındaki kayıtları içermez.`] : []),
        ...(closing?.note ? [closing.note] : []),
      ],
      stats: salesStats(data.summary, data.products),
      tables: [paymentTable(data.summary), posTable, categoryTable(data.categories), productTable(data.products)],
      fileName: `${fileName('Gün sonu raporu', { from: data.day, to: data.day })}${closing ? `-r${closing.revision}` : ''}`,
    },
  };
}
