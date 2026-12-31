import type { Db } from '@/db/types';
import { dayBounds, isDay, timeZoneLabel, toDay, type Day, type DayRange } from '@/lib/dates';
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

type TypeTotals = Omit<PosTotals, 'coversAll'> & { day: Day; report_type: 'pos' | 'register' };

/**
 * Kasa raporu kartlı satışları da içerir. Aynı günün kart raporu ona eklenmez;
 * kartta büyük olan tutar bir kez sayılır, kasa raporunda kart yoksa kart raporundan tamamlanır.
 */
function combine(rows: TypeTotals[]): PosTotals | null {
  const cards = rows.find((r) => r.report_type === 'pos');
  const register = rows.find((r) => r.report_type === 'register');
  if (!register) return cards ? { ...pick(cards), coversAll: false } : null;
  if (!cards) return { ...pick(register), coversAll: true };
  const card = register.card === 0 ? cards.card : Math.max(register.card, cards.card);
  const extra = card - register.card;
  // Yöntemi belirsiz kasa tutarı kartları zaten içeriyor olabilir.
  const unknown = register.total - register.cash - register.card - register.other;
  return {
    reportCount: register.reportCount + cards.reportCount, coversAll: true, cash: register.cash, card, other: register.other,
    total: register.total + (unknown > 0 ? Math.max(0, extra - unknown) : extra), refund: Math.max(register.refund, cards.refund),
  };
}
const pick = ({ reportCount, total, cash, card, other, refund }: TypeTotals) => ({ reportCount, total, cash, card, other, refund });

/** Raporu olan günlerin POS/kasa toplamları */
export async function getPosTotalsByDay(db: Db, range: DayRange): Promise<Map<Day, PosTotals>> {
  const rows = await db.all<TypeTotals>(
    `SELECT report_day AS day, report_type, COUNT(*) AS reportCount, SUM(total_amount) AS total, SUM(cash_amount) AS cash,
            SUM(card_amount) AS card, SUM(other_amount) AS other, SUM(refund_amount) AS refund
       FROM pos_reports WHERE report_day BETWEEN ? AND ? GROUP BY report_day, report_type`, [range.from, range.to]);
  const days = new Map<Day, PosTotals>();
  for (const day of new Set(rows.map((r) => r.day))) days.set(day, combine(rows.filter((r) => r.day === day))!);
  return days;
}
export const getPosTotals = async (db: Db, day: Day): Promise<PosTotals | null> => (await getPosTotalsByDay(db, { from: day, to: day })).get(day) ?? null;

export const posDifference = (pos: PosTotals, summary: Pick<SalesSummary, 'groups'>): number =>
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
