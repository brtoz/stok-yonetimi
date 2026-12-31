import { formatDateTime, formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import type { DayClosing, DayEndData } from '@/services/dayEnd';
import { METHOD_GROUP_LABELS, type MethodGroup } from '@/services/domain';

import { categoryChart, categoryTable, fileName, paymentTable, productTable, salesStats } from './load';
import { sumOf, table, type ReportResult, type ReportTable } from './types';

export interface PosLine { key: string; label: string; app: number; pos: number; difference: number }
/** Yalnızca POS raporunun kapsadığı ödeme grupları karşılaştırılır. */
export function posLines(data: DayEndData): PosLine[] {
  const { pos, posDifference, posBranches = [] } = data;
  if (!pos || posDifference === null) return [];
  if (posBranches.length > 1) {
    // Her şube kendi raporunun kapsamıyla karşılaştırılır; kapsamlar farklı olabileceği için yöntem toplamı verilmez.
    const lines = posBranches.map((b): PosLine => {
      const reported = b.pos.coversAll ? b.pos.total : b.pos.card;
      return { key: `branch-${b.branchId}`, label: `${b.branchName} (${b.pos.coversAll ? 'tüm ödemeler' : 'yalnız kart'})`, app: reported - b.difference, pos: reported, difference: b.difference };
    });
    return [...lines, { key: 'total', label: 'Toplam', app: sumOf(lines, (l) => l.app), pos: sumOf(lines, (l) => l.pos), difference: posDifference }];
  }
  // Raporu olmayan şubenin satışı karşılaştırmaya girmez.
  const groups = posBranches[0]?.groups ?? data.summary.groups;
  const line = (key: MethodGroup): PosLine => ({ key, label: METHOD_GROUP_LABELS[key], app: groups[key], pos: pos[key], difference: pos[key] - groups[key] });
  if (!pos.coversAll) return [line('card')];
  const { cash, card, other } = groups;
  const total = { key: 'total', label: 'Toplam', app: cash + card + other, pos: pos.total, difference: posDifference };
  // Raporda yöntemi belirsiz tutar varsa yöntem bazında fark hesaplanamaz.
  return pos.cash + pos.card + pos.other === pos.total ? [line('cash'), line('card'), line('other'), total] : [total];
}
export const differenceText = (difference: number) =>
  difference === 0 ? 'Fark yok' : `${formatMoney(Math.abs(difference))} ${difference > 0 ? 'fazla (POS yüksek)' : 'eksik (POS düşük)'}`;

/** Bitiş anı dahil değildir; gece yarısına kadar demektir. */
export const coverage = (data: Pick<DayEndData, 'rangeStart' | 'rangeEnd'>) => `${formatDateTime(data.rangeStart)} – ${formatDateTime(data.rangeEnd)}`;

/** Gün sonunun kapsadığı şube. Şube desteğinden önceki arşivler bütün işletmeyi kapsar. */
export const dayEndBranch = (data: Pick<DayEndData, 'branchId' | 'branchName'>, multi: boolean): string | undefined =>
  data.branchId ? (data.branchName ?? undefined) : multi ? 'Tüm şubeler' : undefined;

/** `branch`: birden fazla şube varken raporun kapsamı */
export function dayEndReport(data: DayEndData, info: { businessName: string; branch?: string; closing?: DayClosing; createdAt: number }): ReportResult {
  const lines = posLines(data);
  const { closing, branch } = info;
  const compared = data.posBranches ?? [];
  const posNote = compared.length > 1 || !data.pos ? 'Her şubenin POS raporu kendi satışlarıyla karşılaştırıldı.' : data.pos.coversAll ? '' : 'Yüklenen POS raporu yalnızca kartı kapsar; nakit ve diğer tahsilat karşılaştırılmadı.';
  // Bütün şubelerin gün sonunda POS raporu eksik kalan şubeler farka girmez; hangilerinin girdiği yazılmalıdır.
  const posScope = branch && !data.branchId && compared.length ? `Karşılaştırılan: ${compared.map((b) => b.branchName).join(', ')}. POS raporu olmayan şubelerin satışı farka katılmaz.` : '';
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
    note: !data.pos ? undefined : [posNote, posScope, 'Fark = POS − uygulama.'].filter(Boolean).join(' '),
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
      branch,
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
      fileName: `${fileName(`Gün sonu raporu${data.branchId && branch ? ` ${branch}` : ''}`, { from: data.day, to: data.day })}${closing ? `-r${closing.revision}` : ''}`,
    },
  };
}
