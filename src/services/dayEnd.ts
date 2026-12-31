import type { Db } from '@/db/types';
import { dayBounds, isDay, timeZoneLabel, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { blankToNull } from '@/lib/text';

import { getCategorySales, getProductSales, getSalesSummary, type CategorySalesRow, type ProductSalesRow, type SalesSummary } from './reports';
import { getSettings, methodNote } from './settings';

export interface PosTotals {
  reportCount: number;
  /** 'pos' raporları yalnız kartı kapsar; en az bir 'register' raporu varsa nakit/diğer de karşılaştırılır. */
  coversAll: boolean;
  total: number;
  cash: number;
  card: number;
  other: number;
  refund: number;
}
export interface DayEndData {
  day: Day;
  timeZone: string;
  rangeStart: number;
  rangeEnd: number;
  method: string;
  summary: SalesSummary;
  products: ProductSalesRow[];
  categories: CategorySalesRow[];
  pos: PosTotals | null;
  /** POS − uygulama; yalnızca kapsanan ödeme grupları karşılaştırılır. Rapor yoksa null. */
  posDifference: number | null;
}
export interface DayClosing {
  id: number;
  day: Day;
  revision: number;
  time_zone: string;
  range_start: number;
  range_end: number;
  note: string | null;
  created_at: number;
  data: DayEndData;
}

export async function getPosTotals(db: Db, day: Day): Promise<PosTotals | null> {
  const row = (await db.get<PosTotals & { registers: number }>(
    `SELECT COUNT(*) AS reportCount, COALESCE(SUM(report_type = 'register'),0) AS registers, COALESCE(SUM(total_amount),0) AS total,
            COALESCE(SUM(cash_amount),0) AS cash, COALESCE(SUM(card_amount),0) AS card, COALESCE(SUM(other_amount),0) AS other,
            COALESCE(SUM(refund_amount),0) AS refund FROM pos_reports WHERE report_day = ?`, [day]))!;
  if (!row.reportCount) return null;
  const { registers, ...totals } = row;
  return { ...totals, coversAll: registers > 0 };
}

export const posDifference = (pos: PosTotals, summary: SalesSummary): number =>
  pos.coversAll ? pos.total - (summary.groups.cash + summary.groups.card + summary.groups.other) : pos.card - summary.groups.card;

/** Canlı gün sonu verisi (arşivlemeden). */
export async function buildDayEnd(db: Db, day: Day): Promise<DayEndData> {
  const range = { from: day, to: day };
  const summary = await getSalesSummary(db, range);
  const pos = await getPosTotals(db, day);
  const { start, end } = dayBounds(day);
  return {
    day,
    timeZone: timeZoneLabel(start),
    rangeStart: start,
    rangeEnd: end,
    method: methodNote(await getSettings(db)),
    summary,
    products: await getProductSales(db, range),
    categories: await getCategorySales(db, range),
    pos,
    posDifference: pos && posDifference(pos, summary),
  };
}

/** Raporu arşivler. Stok ve satışlara dokunmaz; aynı gün yeniden kapatılırsa yeni revizyon açılır. */
export function closeDay(db: Db, day: Day, note?: string): Promise<number> {
  return db.tx(async (tx) => {
    if (!isDay(day) || day > toDay()) throw new AppError('Gelecek bir gün için gün sonu alınamaz.');
    const data = await buildDayEnd(tx, day);
    const last = await tx.get<{ r: number }>('SELECT COALESCE(MAX(revision),0) AS r FROM day_closings WHERE day = ?', [day]);
    const { lastId } = await tx.run(
      'INSERT INTO day_closings (day, revision, time_zone, range_start, range_end, payload, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [day, last!.r + 1, data.timeZone, data.rangeStart, data.rangeEnd, JSON.stringify(data), blankToNull(note), Date.now()]);
    return lastId;
  });
}

const parse = ({ payload, ...row }: DayClosing & { payload: string }): DayClosing => ({ ...row, data: JSON.parse(payload) });
export async function listClosings(db: Db, limit = 60): Promise<DayClosing[]> {
  const rows = await db.all<DayClosing & { payload: string }>('SELECT * FROM day_closings ORDER BY day DESC, revision DESC LIMIT ?', [limit]);
  return rows.map(parse);
}
export async function getClosing(db: Db, id: number): Promise<DayClosing | null> {
  const row = await db.get<DayClosing & { payload: string }>('SELECT * FROM day_closings WHERE id = ?', [id]);
  return row && parse(row);
}
