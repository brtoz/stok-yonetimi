import { fileName } from '@/features/reports/load';
import { table, type ReportResult, type RowView } from '@/features/reports/types';
import { formatRange, formatDayShort, formatTime, timeZoneLabel } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { ledgerTitle, type LedgerRow, type Statement } from '@/services/customers';
import { PAYMENT_LABELS } from '@/services/domain';

import { balanceText } from './labels';

type Line = LedgerRow | 'opening';
const methodText = (row: LedgerRow) => (row.payment_method ? [PAYMENT_LABELS[row.payment_method], row.payment_reference].filter(Boolean).join(' · ') : null);
const titleOf = (row: LedgerRow) => `${ledgerTitle(row)}${row.cancelled ? ' (iptal edildi)' : ''}`;

/** Müşteriye verilebilecek hesap özeti. İç notlar ve düzeltme nedenleri bilerek yazılmaz. */
export function statementReport(data: Statement, info: { businessName: string; multi: boolean; createdAt: number }): ReportResult {
  const { customer, range, rows, opening, closing, debit, credit } = data;
  const lines: Line[] = opening ? ['opening', ...rows] : rows;
  const get = <T>(before: T, pick: (row: LedgerRow) => T) => (line: Line) => (line === 'opening' ? before : pick(line));
  return {
    charts: [],
    empty: lines.length ? undefined : { title: 'Bu dönemde hareket yok', message: 'Tarih aralığını genişletin.' },
    doc: {
      title: `Hesap özeti – ${customer.name}`,
      businessName: info.businessName,
      range: formatRange(range),
      createdAt: info.createdAt,
      timeZone: timeZoneLabel(info.createdAt),
      methodNote: 'Tabloda artı bakiye müşterinin borcu, eksi bakiye müşterinin alacağıdır.',
      notes: ['Bilgi amaçlıdır, mali belge yerine geçmez.'],
      stats: [
        { label: opening < 0 ? 'Dönem başındaki alacak' : 'Dönem başındaki borç', type: 'money', value: Math.abs(opening) },
        { label: 'Eklenen borç', type: 'money', value: debit },
        { label: 'Ödenen ve düşülen', type: 'money', value: credit },
        { label: closing < 0 ? 'Dönem sonundaki alacak' : 'Dönem sonundaki borç', type: 'money', value: Math.abs(closing) },
      ],
      tables: [table<Line>({
        title: 'Hesap hareketleri',
        items: lines,
        columns: [
          { label: 'Tarih', type: 'day', get: get<string | null>(range.from, (r) => r.day), total: 'Toplam' },
          { label: 'İşlem', type: 'text', get: get('Önceki bakiye', (r) => [titleOf(r), r.items].filter(Boolean).join(': ')) },
          { label: 'Ödeme', type: 'text', get: get<string | null>(null, methodText) },
          { label: 'Borç', type: 'money', get: get<number | null>(null, (r) => (r.amount > 0 ? r.amount : null)), total: debit },
          { label: 'Ödenen', type: 'money', get: get<number | null>(null, (r) => (r.amount < 0 ? -r.amount : null)), total: credit },
          { label: 'Bakiye', type: 'money', get: get(opening, (r) => r.balance), total: closing },
        ],
        view: get<RowView>({ key: 'opening', title: 'Önceki bakiye', value: balanceText(opening) }, (r) => ({
          key: `${r.kind}${r.ref_id}`, title: titleOf(r), value: `${r.amount > 0 ? '+' : ''}${formatMoney(r.amount)}`, tone: r.amount < 0 ? 'success' : undefined,
          subtitle: [`${formatDayShort(r.day)}${r.kind === 'opening' ? '' : ` ${formatTime(r.at)}`}`, r.items, methodText(r), info.multi && r.branch_name, balanceText(r.balance)].filter(Boolean).join(' · '),
          href: r.sale_id ? `/sale/${r.sale_id}` : undefined,
        })),
      })],
      fileName: fileName(`Hesap özeti ${customer.name}`, range),
    },
  };
}
