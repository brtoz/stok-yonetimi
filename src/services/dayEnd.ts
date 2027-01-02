import type { Db } from '@/db/types';
import { dayBounds, isDay, timeZoneLabel, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { blankToNull } from '@/lib/text';

import { getCategorySales, getProductSales, getSalesSummary, inBranch, scopeParams, tillGroups, type CategorySalesRow, type ProductSalesRow, type SalesSummary, type Scope, type TillGroups } from './reports';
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
  /** Kasa raporunun veresiye satırları; `total` içindedir, `other` içinde değildir. Yalnızca raporda varsa bulunur. */
  credit?: number;
}
/** `groups`: uygulamadaki kasa hareketi; satışların yanında tahsilat ve para iadesi de içindedir. */
export interface PosBranch { branchId: number; branchName: string; pos: PosTotals; groups: TillGroups; difference: number }
/** Kasada bulunması gereken nakit ve nereden geldiği; çıkışlar da artı tutardır. */
export interface CashTill {
  sales: number;
  collected: number;
  /** Nakit iade ve iptaller */
  refunds: number;
  paidBack: number;
  /** sales + collected − refunds − paidBack */
  expected: number;
}
export interface DayEndData {
  day: Day;
  /** null: bütün şubeler. Şube desteğinden önceki arşivlerde bu alanlar yoktur. */
  branchId?: number | null;
  branchName?: string | null;
  /** POS raporu yüklenmiş şubeler */
  posBranchIds?: number[];
  /** Raporu olan her şubenin POS ve uygulama tutarları; eski arşivlerde yoktur. */
  posBranches?: PosBranch[];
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
  /** Veresiye defterinden önceki arşivlerde yoktur. */
  cash?: CashTill;
}
export interface DayClosing {
  id: number;
  day: Day;
  /** 0: bütün şubeler */
  branch_id: number;
  revision: number;
  time_zone: string;
  range_start: number;
  range_end: number;
  note: string | null;
  created_at: number;
  data: DayEndData;
}

type TypeTotals = Omit<PosTotals, 'coversAll' | 'credit'> & { credit: number } & { day: Day; branch_id: number; report_type: 'pos' | 'register' };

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
  const unknown = register.total - register.cash - register.card - register.other - register.credit;
  return {
    reportCount: register.reportCount + cards.reportCount, coversAll: true, cash: register.cash, card, other: register.other,
    total: register.total + (unknown > 0 ? Math.max(0, extra - unknown) : extra), refund: Math.max(register.refund, cards.refund),
    ...(register.credit ? { credit: register.credit } : {}),
  };
}
const pick = ({ reportCount, total, cash, card, other, refund, credit }: TypeTotals) => ({ reportCount, total, cash, card, other, refund, ...(credit ? { credit } : {}) });

/** Raporu olan gün ve şubelerin POS/kasa toplamları. Kart/kasa birleştirmesi şube içinde yapılır. */
export async function getPosBranchTotals(db: Db, scope: Scope): Promise<{ day: Day; branchId: number; pos: PosTotals }[]> {
  const rows = await db.all<TypeTotals>(
    `SELECT report_day AS day, branch_id, report_type, COUNT(*) AS reportCount, SUM(total_amount) AS total, SUM(cash_amount) AS cash,
            SUM(card_amount) AS card, SUM(other_amount) AS other, SUM(refund_amount) AS refund, SUM(credit_amount) AS credit
       FROM pos_reports WHERE report_day BETWEEN ? AND ? AND ${inBranch('branch_id')} GROUP BY report_day, branch_id, report_type
      ORDER BY report_day, branch_id`, scopeParams(scope));
  const groups = new Map<string, TypeTotals[]>();
  for (const row of rows) {
    const key = `${row.day}|${row.branch_id}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((list) => ({ day: list[0].day, branchId: list[0].branch_id, pos: combine(list)! }));
}
export const getPosTotals = async (db: Db, day: Day, branchId: number): Promise<PosTotals | null> =>
  (await getPosBranchTotals(db, { from: day, to: day, branchId }))[0]?.pos ?? null;

/**
 * Veresiye satış para değildir. Kasa raporu veresiyeyi ayrıca listeliyorsa iki taraf karşılaştırılır; listelemiyorsa
 * uygulamadaki veresiye farka katılmaz ve `creditLeftOut` ile ekranda ayrıca söylenir.
 */
export const comparesCredit = (pos: PosTotals): boolean => pos.coversAll && !!pos.credit;
export const creditLeftOut = (pos: PosTotals, app: TillGroups): number => (pos.coversAll && !pos.credit ? app.credit ?? 0 : 0);
export const posDifference = (pos: PosTotals, app: TillGroups): number =>
  pos.coversAll ? pos.total - (app.cash + app.card + app.other + (comparesCredit(pos) ? app.credit ?? 0 : 0)) : pos.card - app.card;

export async function getCashTill(db: Db, scope: Scope): Promise<CashTill> {
  const till = (await db.get<Omit<CashTill, 'expected'>>(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'sale' THEN amount END),0) AS sales, COALESCE(SUM(CASE WHEN kind LIKE 'collection%' THEN amount END),0) AS collected,
            COALESCE(-SUM(CASE WHEN kind IN ('cancel','return') THEN amount END),0) AS refunds, COALESCE(-SUM(CASE WHEN kind LIKE 'payback%' THEN amount END),0) AS paidBack
       FROM till_facts WHERE payment_method = 'cash' AND day BETWEEN ? AND ? AND ${inBranch('branch_id')}`, scopeParams(scope)))!;
  return { ...till, expected: till.sales + till.collected - till.refunds - till.paidBack };
}

/**
 * Günün POS toplamı ve farkı. Birden fazla şubede her şube kendi satışıyla
 * karşılaştırılır; raporu olmayan şubenin satışı farka katılmaz.
 */
export async function getPosComparison(db: Db, day: Day, branchId?: number): Promise<{ pos: PosTotals; difference: number; branches: PosBranch[] } | null> {
  const parts = await getPosBranchTotals(db, { from: day, to: day, branchId });
  if (!parts.length) return null;
  const names = new Map((await db.all<{ id: number; name: string }>('SELECT id, name FROM branches')).map((b) => [b.id, b.name]));
  const branches: PosBranch[] = [];
  const pos: PosTotals = { reportCount: 0, coversAll: parts.every((p) => p.pos.coversAll), total: 0, cash: 0, card: 0, other: 0, refund: 0 };
  for (const part of parts) {
    const groups = tillGroups(await getSalesSummary(db, { from: day, to: day, branchId: part.branchId }));
    branches.push({ branchId: part.branchId, branchName: names.get(part.branchId) ?? '', pos: part.pos, groups, difference: posDifference(part.pos, groups) });
    for (const key of ['reportCount', 'total', 'cash', 'card', 'other', 'refund'] as const) pos[key] += part.pos[key];
    if (part.pos.credit) pos.credit = (pos.credit ?? 0) + part.pos.credit;
  }
  return { pos, difference: branches.reduce((t, b) => t + b.difference, 0), branches };
}

/** Canlı gün sonu verisi (arşivlemeden). */
export async function buildDayEnd(db: Db, day: Day, branchId?: number): Promise<DayEndData> {
  const range = { from: day, to: day, branchId };
  const summary = await getSalesSummary(db, range);
  const comparison = await getPosComparison(db, day, branchId);
  const branch = branchId ? await db.get<{ name: string }>('SELECT name FROM branches WHERE id = ?', [branchId]) : null;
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
    branchId: branchId ?? null,
    branchName: branch?.name ?? null,
    pos: comparison?.pos ?? null,
    posDifference: comparison?.difference ?? null,
    posBranchIds: comparison?.branches.map((b) => b.branchId) ?? [],
    posBranches: comparison?.branches ?? [],
    cash: await getCashTill(db, range),
  };
}

/** Raporu arşivler. Stok ve satışlara dokunmaz; aynı gün yeniden kapatılırsa yeni revizyon açılır. */
export function closeDay(db: Db, day: Day, note?: string, branchId?: number): Promise<number> {
  return db.tx(async (tx) => {
    if (!isDay(day) || day > toDay()) throw new AppError('Gelecek bir gün için gün sonu alınamaz.');
    const data = await buildDayEnd(tx, day, branchId);
    const last = await tx.get<{ r: number }>('SELECT COALESCE(MAX(revision),0) AS r FROM day_closings WHERE day = ? AND branch_id = ?', [day, branchId ?? 0]);
    const { lastId } = await tx.run(
      'INSERT INTO day_closings (day, branch_id, revision, time_zone, range_start, range_end, payload, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [day, branchId ?? 0, last!.r + 1, data.timeZone, data.rangeStart, data.rangeEnd, JSON.stringify(data), blankToNull(note), Date.now()]);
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
