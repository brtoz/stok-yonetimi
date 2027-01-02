import type { Db, SqlValue } from '@/db/types';
import { formatDay, isDay, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { blankToNull } from '@/lib/text';
import { comparesCredit, creditLeftOut, getPosTotals, type PosTotals } from '@/services/dayEnd';
import { collectPayment, type EntryResult } from '@/services/customers';
import { isCreditText, methodGroup, type PaymentMethod, type SaleMethodGroup, type SalePaymentMethod } from '@/services/domain';
import { getSettings } from '@/services/settings';

import { buildUnits, matchTransactions, suggestByTime, type EngineTx, type Fact, type MatchStatus, type Outcome, type Unit } from './engine';
import { withFingerprints, type PosRow, type ReportType } from './parse';

/** GDD 11.4: farkın olası nedenleri */
export const REASONS = [
  { value: 'missing_sale', label: 'Eksik satış kaydı' },
  { value: 'extra_sale', label: 'Fazla satış kaydı' },
  { value: 'refund', label: 'İptal/iade' },
  { value: 'wrong_method', label: 'Yanlış ödeme yöntemi' },
  { value: 'manual', label: 'Manuel işlem' },
  { value: 'other', label: 'Diğer' },
] as const;
export type Reason = (typeof REASONS)[number]['value'];
export const reasonLabel = (value: string | null) => REASONS.find((r) => r.value === value)?.label ?? null;

export interface PosReport {
  id: number;
  branch_id: number;
  report_day: Day;
  report_type: ReportType;
  source: 'xlsx' | 'csv' | 'manual';
  total_amount: number;
  cash_amount: number;
  card_amount: number;
  other_amount: number;
  /** Veresiye satırları; `other_amount` içinde değildir */
  credit_amount: number;
  refund_amount: number;
  transaction_count: number;
  has_transactions: number;
  imported_file: string | null;
  notes: string | null;
  created_at: number;
}
export interface PosTransaction extends EngineTx { reportId: number; rawMethod: string | null }
interface RecordRow {
  id: number;
  pos_transaction_id: number | null;
  unit_key: string | null;
  sale_id: number | null;
  match_status: MatchStatus;
  amount_difference: number;
  is_confirmed: number;
  candidates: string | null;
  reason: Reason | null;
  notes: string | null;
}

/* ---------- Rapor kaydı ---------- */

async function refreshReport(tx: Db, id: number): Promise<void> {
  await tx.run(
    `UPDATE pos_reports SET (total_amount, cash_amount, card_amount, other_amount, credit_amount, refund_amount, transaction_count) =
       (SELECT COALESCE(SUM(amount),0), COALESCE(SUM(CASE WHEN method_group = 'cash' THEN amount END),0), COALESCE(SUM(CASE WHEN method_group = 'card' THEN amount END),0),
               COALESCE(SUM(CASE WHEN method_group = 'other' AND NOT is_credit THEN amount END),0), COALESCE(SUM(CASE WHEN is_credit THEN amount END),0), COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END),0), COUNT(*)
          FROM pos_transactions WHERE pos_report_id = ?) WHERE id = ?`, [id, id]);
}

/** İki şubenin birbirine benzeyen satırları mükerrer sayılmasın; ilk şubede ön ek yoktur (V1 kayıtlarıyla uyum). */
const branchPrefix = (branchId: number) => (branchId === 1 ? '' : `s${branchId}:`);

/** Bu satırlardan daha önce aktarılmış olanların parmak izleri */
async function existingFingerprints(db: Db, rows: PosRow[], branchId: number): Promise<Set<string>> {
  const days = [...new Set(rows.map((r) => r.day))];
  const found = new Set<string>();
  for (let i = 0; i < days.length; i += 200) {
    const part = days.slice(i, i + 200);
    const stored = await db.all<{ fingerprint: string }>(`SELECT fingerprint FROM pos_transactions WHERE branch_id = ? AND day IN (${part.map(() => '?').join(',')})`, [branchId, ...part]);
    stored.forEach((r) => found.add(branchId === 1 ? r.fingerprint : r.fingerprint.slice(branchPrefix(branchId).length)));
  }
  return found;
}
export async function countDuplicates(db: Db, rows: PosRow[], branchId: number): Promise<number> {
  const existing = await existingFingerprints(db, rows, branchId);
  return withFingerprints(rows).filter((r) => existing.has(`${r.base}|${r.occurrence}`)).length;
}

export interface ImportInput {
  rows: PosRow[];
  type: ReportType;
  /** Raporun ait olduğu şube; verilmezse etkin şube */
  branchId?: number;
  source: 'xlsx' | 'csv';
  file?: string;
  /** true: aynı görünen satırlar başka bir cihazdan geliyor, yine de ekle */
  keepDuplicates?: boolean;
}
export interface ImportResult { days: { day: Day; added: number }[]; added: number; duplicates: number }

/** Her gün için ayrı rapor açar; daha önce aktarılmış satırları atlar ve sayısını bildirir. */
export async function importTransactions(db: Db, input: ImportInput): Promise<ImportResult> {
  if (!input.rows.length) throw new AppError('Aktarılacak satır yok.');
  return db.tx(async (tx): Promise<ImportResult> => {
    const branchId = input.branchId ?? (await getSettings(tx)).activeBranchId;
    const existing = await existingFingerprints(tx, input.rows, branchId);
    let duplicates = 0;
    const byDay = new Map<Day, (PosRow & { fingerprint: string })[]>();
    for (const row of withFingerprints(input.rows)) {
      if (!isDay(row.day) || !Number.isSafeInteger(row.amount) || row.amount === 0) throw new AppError('Aktarılacak satırlarda geçersiz tarih veya tutar var.');
      if (input.type === 'pos' && row.group && row.group !== 'card') throw new AppError('Kart raporu nakit veya diğer ödemeleri içeremez.');
      let { occurrence } = row;
      if (existing.has(`${row.base}|${occurrence}`)) {
        if (!input.keepDuplicates) { duplicates++; continue; }
        while (existing.has(`${row.base}|${occurrence}`)) occurrence++;
      }
      const fingerprint = `${row.base}|${occurrence}`;
      existing.add(fingerprint);
      const list = byDay.get(row.day) ?? [];
      list.push({ ...row, fingerprint });
      byDay.set(row.day, list);
    }
    const days: ImportResult['days'] = [];
    for (const day of [...byDay.keys()].sort()) {
      const rows = byDay.get(day)!;
      const { lastId } = await tx.run(
        'INSERT INTO pos_reports (branch_id, report_day, report_type, source, total_amount, has_transactions, imported_file, created_at) VALUES (?,?,?,?,0,1,?,?)',
        [branchId, day, input.type, input.source, blankToNull(input.file), Date.now()]);
      for (let i = 0; i < rows.length; i += 100) {
        const part = rows.slice(i, i + 100);
        await tx.run(
          `INSERT INTO pos_transactions (branch_id, pos_report_id, transaction_number, day, time_minutes, amount, method_group, raw_method, fingerprint, is_credit) VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',')}`,
          part.flatMap((r): SqlValue[] => {
            // Veresiye satırının grubu hep 'other' kalır; yoksa tutarı hem yönteminde hem veresiyede toplanırdı.
            const isCredit = input.type === 'register' && isCreditText(r.rawMethod);
            return [branchId, lastId, r.number, r.day, r.minutes, r.amount, input.type === 'pos' ? 'card' : isCredit ? 'other' : r.group, r.rawMethod, branchPrefix(branchId) + r.fingerprint, isCredit ? 1 : 0];
          }));
      }
      await refreshReport(tx, lastId);
      days.push({ day, added: rows.length });
    }
    for (const { day } of days) await writeDay(tx, day, branchId);
    return { days, duplicates, added: days.reduce((n, d) => n + d.added, 0) };
  });
}

export interface ManualReport {
  day: Day;
  type: ReportType;
  /** Verilmezse etkin şube */
  branchId?: number;
  /** Net tutarlar (iadeler düşülmüş). Kasa raporunda dağılım bilinmiyorsa null bırakılır. */
  total: number;
  cash?: number | null;
  card?: number | null;
  other?: number | null;
  /** Rapor veresiyeyi ayrıca gösteriyorsa */
  credit?: number | null;
  refund?: number;
  count?: number;
  notes?: string;
}
export async function saveManualReport(db: Db, input: ManualReport): Promise<number> {
  const split = input.type === 'pos' ? [0, input.total, 0, 0] : [input.cash, input.card, input.other, input.credit];
  const known = split.some((v) => v !== null && v !== undefined);
  const [cash, card, other, credit] = split.map((v) => v ?? 0);
  const refund = input.refund ?? 0;
  const count = input.count ?? 0;
  if (!isDay(input.day) || input.day > toDay()) throw new AppError('Rapor tarihi gelecekte olamaz.');
  if (![input.total, cash, card, other, credit, refund, count].every(Number.isSafeInteger)) throw new AppError('Tutar geçersiz.');
  if (refund < 0 || count < 0) throw new AppError('İade tutarı ve işlem sayısı eksi olamaz.');
  if (known && cash + card + other + credit !== input.total) throw new AppError('Nakit, kart, diğer ve veresiye tutarlarının toplamı rapor toplamına eşit olmalıdır.');
  return db.tx(async (tx) => {
    const branchId = input.branchId ?? (await getSettings(tx)).activeBranchId;
    const { lastId } = await tx.run(
      `INSERT INTO pos_reports (branch_id, report_day, report_type, source, total_amount, cash_amount, card_amount, other_amount, credit_amount, refund_amount, transaction_count, has_transactions, notes, created_at)
       VALUES (?,?,?,'manual',?,?,?,?,?,?,?,0,?,?)`,
      [branchId, input.day, input.type, input.total, cash, card, other, credit, refund, count, blankToNull(input.notes), Date.now()]);
    await writeDay(tx, input.day, branchId);
    return lastId;
  });
}

export function deleteReport(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    const report = await tx.get<PosReport>('SELECT * FROM pos_reports WHERE id = ?', [id]);
    if (!report) throw new AppError('Rapor bulunamadı.', 'not_found');
    // Satırlar ve onlara bağlı eşleştirmeler FK ile silinir
    await tx.run('DELETE FROM pos_reports WHERE id = ?', [id]);
    await writeDay(tx, report.report_day, report.branch_id);
    if (!(await tx.get('SELECT 1 AS x FROM pos_reports WHERE report_day = ? AND branch_id = ?', [report.report_day, report.branch_id]))) {
      await tx.run('DELETE FROM reconciliation_days WHERE day = ? AND branch_id = ?', [report.report_day, report.branch_id]);
    }
  });
}

/* ---------- Eşleştirme ---------- */

/** Günün ödeme, tahsilat ve para iadesi hareketleri. Aynı gün iptal edilen kayıt iki yönde de sayılmaz. */
export async function getUnits(db: Db, day: Day, branchId: number): Promise<Unit[]> {
  const rows = await db.all<{ kind: Fact['kind']; ref_id: number; sale_id: number | null; customer_id: number | null; customer_name: string | null; payment_method: SalePaymentMethod; amount: number; payment_reference: string | null; at: number; transaction_number: string | null }>(
    `SELECT f.kind, f.ref_id, f.sale_id, f.payment_method, f.amount, f.payment_reference, f.at, s.transaction_number, c.id AS customer_id, c.name AS customer_name
       FROM till_facts f LEFT JOIN sales s ON s.id = f.sale_id LEFT JOIN customer_entries e ON f.sale_id IS NULL AND e.id = f.ref_id
       LEFT JOIN customers c ON c.id = COALESCE(s.customer_id, f.customer_id)
      WHERE f.day = ? AND f.branch_id = ? AND NOT (f.kind IN ('sale','cancel') AND s.status = 'cancelled' AND s.cancelled_day = s.sale_day)
        AND NOT (f.sale_id IS NULL AND e.cancelled_day IS NOT NULL AND e.cancelled_day = e.day)
      ORDER BY f.at, f.kind, f.ref_id, f.payment_method, f.amount, f.payment_reference`, [day, branchId]);
  return buildUnits(rows.map((r) => {
    const at = new Date(r.at);
    return {
      kind: r.kind, refId: r.ref_id, saleId: r.sale_id, group: methodGroup(r.payment_method), amount: r.amount, reference: r.payment_reference,
      saleNumber: r.transaction_number, customerId: r.customer_id, customerName: r.customer_name, minutes: at.getHours() * 60 + at.getMinutes(),
    };
  }));
}

const getTransactions = (db: Db, day: Day, branchId: number) =>
  db.all<PosTransaction>(
    `SELECT id, pos_report_id AS reportId, transaction_number AS number, time_minutes AS minutes, amount, CASE WHEN is_credit THEN 'credit' ELSE method_group END AS "group", raw_method AS rawMethod
       FROM pos_transactions WHERE day = ? AND branch_id = ? ORDER BY COALESCE(time_minutes, 1440), id`, [day, branchId]);
const getReports = (db: Db, day: Day, branchId: number) => db.all<PosReport>('SELECT * FROM pos_reports WHERE report_day = ? AND branch_id = ? ORDER BY id', [day, branchId]);
const getRecords = (db: Db, day: Day, branchId: number) => db.all<RecordRow>('SELECT * FROM reconciliation_records WHERE day = ? AND branch_id = ? ORDER BY id', [day, branchId]);

interface DayState {
  reports: PosReport[];
  txs: PosTransaction[];
  /** Bütün ödeme birimleri; `inScope` karşılaştırmaya girenleri seçer */
  units: Unit[];
  coversAll: boolean;
  records: RecordRow[];
  /** Yalnız toplam içeren rapor var: karşılığı bulunamayan satışa "POS'ta yok" denemez */
  hasTotalsOnly: boolean;
}
async function loadState(db: Db, day: Day, branchId: number): Promise<DayState> {
  const reports = await getReports(db, day, branchId);
  return {
    reports, txs: await getTransactions(db, day, branchId), units: await getUnits(db, day, branchId), records: await getRecords(db, day, branchId),
    coversAll: reports.some((r) => r.report_type === 'register'), hasTotalsOnly: reports.some((r) => !r.has_transactions),
  };
}
const inScope = (state: DayState) => (unit: Unit) => state.coversAll || unit.group === 'card';

interface Plan { insert: Outcome[]; remove: number[]; unlinked: Unit[] }
function planDay(state: DayState): Plan {
  if (!state.txs.length) return { insert: [], remove: state.records.map((r) => r.id), unlinked: [] };
  const scope = inScope(state);
  const known = new Map(state.units.map((u) => [u.key, u]));
  // Onaylı kayıt, dayandığı uygulama kaydı hâlâ duruyorsa korunur
  const kept = state.records.filter((r) => {
    if (!r.is_confirmed) return false;
    const unit = r.unit_key === null ? null : known.get(r.unit_key);
    return unit === null || (unit !== undefined && (r.pos_transaction_id !== null || scope(unit)));
  });
  const outcomes = matchTransactions({
    txs: state.txs, units: state.units.filter(scope), allUnits: state.units,
    fixed: kept.map((r) => ({ posId: r.pos_transaction_id, unitKey: r.unit_key })),
  });
  // Rapor veresiyeyi ayrıca listelemiyorsa veresiye satış "POS'ta yok" sayılmaz; yöntemi belirsiz satırla yine eşleşebilir.
  const listsCredit = state.reports.some((r) => r.credit_amount !== 0);
  const missing = outcomes.filter((o) => o.status === 'missing_in_pos' && (listsCredit || known.get(o.unitKey!)!.group !== 'credit'));
  const wanted = [...outcomes.filter((o) => o.status !== 'missing_in_pos'), ...(state.hasTotalsOnly ? [] : missing)];
  const signature = (pos: number | null, unit: string | null, status: string, difference: number, candidates: string | null) =>
    [pos, unit, status, difference, candidates].join('|');
  const pending = new Map(wanted.map((o) => [signature(o.posId, o.unitKey, o.status, o.difference, candidateJson(o)), o]));
  const keptIds = new Set(kept.map((r) => r.id));
  const remove: number[] = [];
  for (const r of state.records) {
    if (keptIds.has(r.id)) continue;
    // Değişmeyen kaydın kimliği korunur
    if (!r.is_confirmed && pending.delete(signature(r.pos_transaction_id, r.unit_key, r.match_status, r.amount_difference, r.candidates))) continue;
    remove.push(r.id);
  }
  return {
    insert: [...pending.values()], remove,
    unlinked: state.hasTotalsOnly ? missing.map((o) => known.get(o.unitKey!)!) : [],
  };
}
const candidateJson = (o: Outcome) => (o.candidates.length ? JSON.stringify(o.candidates) : null);

async function writeDay(tx: Db, day: Day, branchId: number): Promise<void> {
  const { insert, remove } = planDay(await loadState(tx, day, branchId));
  for (const id of remove) await tx.run('DELETE FROM reconciliation_records WHERE id = ?', [id]);
  for (const o of insert) {
    await tx.run(
      'INSERT INTO reconciliation_records (branch_id, day, pos_transaction_id, unit_key, sale_id, match_status, amount_difference, candidates, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [branchId, day, o.posId, o.unitKey, o.saleId, o.status, o.difference, candidateJson(o), Date.now()]);
  }
}

/** Satış veya rapor değiştiyse günü yeniden eşleştirir. Değişiklik yoksa hiçbir şey yazmaz (ekran döngüye girmez). */
export async function syncDay(db: Db, day: Day, branchId: number): Promise<boolean> {
  const plan = planDay(await loadState(db, day, branchId));
  if (!plan.insert.length && !plan.remove.length) return false;
  await db.tx((tx) => writeDay(tx, day, branchId));
  return true;
}

/** Geçmiş bir güne satış ya da tahsilat eklenince o günün bekleyen kayıtlarını yeniden eşleştirir; sonuç, gün açılmasını beklemez. */
export async function syncBackdated(db: Db): Promise<void> {
  const days = await db.all<{ day: Day; branch_id: number }>(
    `SELECT r.day, r.branch_id FROM reconciliation_records r JOIN sales s ON s.sale_day = r.day AND s.branch_id = r.branch_id
      WHERE r.is_confirmed = 0 AND r.match_status <> 'matched' AND s.sale_at < s.created_at AND s.created_at >= r.created_at
     UNION
     SELECT r.day, r.branch_id FROM reconciliation_records r JOIN customer_entries e ON e.day = r.day AND e.branch_id = r.branch_id AND e.payment_method IS NOT NULL
      WHERE r.is_confirmed = 0 AND r.match_status <> 'matched' AND e.at < e.created_at AND e.created_at >= r.created_at`);
  for (const { day, branch_id } of days) await syncDay(db, day, branch_id);
}

/* ---------- Okuma ---------- */

export interface MatchRecord {
  id: number;
  status: MatchStatus;
  confirmed: boolean;
  difference: number;
  reason: Reason | null;
  notes: string | null;
  tx: PosTransaction | null;
  unit: Unit | null;
  candidates: Unit[];
}
/** Kart ve nakde veresiye tahsilatı dahildir. `credit`, yalnızca rapor veresiyeyi listeliyorsa toplama girer. */
export interface Totals { total: number; cash: number; card: number; other: number; credit: number }
export interface DayDetail {
  day: Day;
  branchId: number;
  reports: PosReport[];
  coversAll: boolean;
  hasTransactions: boolean;
  hasTotalsOnly: boolean;
  /** Hem kasa hem POS raporu: kart toplamı bir kez sayılır ama aynı satışın iki satırı olabilir */
  mixedTypes: boolean;
  pos: PosTotals;
  /** Kapsamdaki uygulama toplamları */
  app: Totals;
  difference: number;
  /** Rapor veresiyeyi ayrıca listelemediği için farka katılmayan veresiye satış */
  creditLeftOut: number;
  /** POS raporunda yöntemi belli olmayan tutar */
  unknownMethod: number;
  records: MatchRecord[];
  counts: Record<MatchStatus, number> & { unresolved: number };
  /** Toplam içeren rapor yüzünden "POS'ta yok" denemeyen uygulama kayıtları */
  unlinked: { count: number; total: number };
  suggestions: { recordId: number; unitKey: string }[];
  units: Unit[];
  differenceReason: Reason | null;
  differenceNotes: string | null;
}

const appTotals = (units: Unit[], pos: PosTotals): Totals => {
  const of = (group: SaleMethodGroup) => (pos.coversAll || group === 'card' ? units.filter((u) => u.shape === 'group' && u.group === group).reduce((n, u) => n + u.amount, 0) : 0);
  const [cash, card, other, credit] = [of('cash'), of('card'), of('other'), of('credit')];
  return { cash, card, other, credit, total: cash + card + other + (comparesCredit(pos) ? credit : 0) };
};
const compared = (pos: PosTotals) => (pos.coversAll ? pos.total : pos.card);

/** Günü gerekiyorsa yeniden eşleştirir ve ekran için birleştirir. Raporu olmayan gün için null. */
export async function getDayDetail(db: Db, day: Day, branchId: number): Promise<DayDetail | null> {
  await syncDay(db, day, branchId);
  const state = await loadState(db, day, branchId);
  const pos = await getPosTotals(db, day, branchId);
  if (!pos || !state.reports.length) return null;
  const note = await db.get<{ difference_reason: Reason | null; notes: string | null }>('SELECT * FROM reconciliation_days WHERE day = ? AND branch_id = ?', [day, branchId]);
  const units = new Map(state.units.map((u) => [u.key, u]));
  const txs = new Map(state.txs.map((t) => [t.id, t]));
  const records = state.records.map((r): MatchRecord => ({
    id: r.id, status: r.match_status, confirmed: !!r.is_confirmed, difference: r.amount_difference, reason: r.reason, notes: r.notes,
    tx: r.pos_transaction_id === null ? null : txs.get(r.pos_transaction_id) ?? null, unit: r.unit_key === null ? null : units.get(r.unit_key) ?? null,
    candidates: (JSON.parse(r.candidates ?? '[]') as string[]).flatMap((k) => units.get(k) ?? []),
  })).sort((a, b) => minuteOf(a) - minuteOf(b) || a.id - b.id);
  const counts: DayDetail['counts'] = { matched: 0, amount_diff: 0, missing_in_app: 0, missing_in_pos: 0, manual_review: 0, unresolved: 0 };
  for (const r of records) {
    counts[r.status]++;
    if (!r.confirmed && r.status !== 'matched') counts.unresolved++;
  }
  const { unlinked } = planDay(state);
  const app = appTotals(state.units, pos);
  const reviews = records.filter((r) => r.status === 'manual_review' && !r.confirmed && r.tx);
  const recordOf = new Map(reviews.map((r) => [r.tx!.id, r.id]));
  return {
    day, branchId, reports: state.reports, coversAll: state.coversAll, hasTransactions: state.txs.length > 0, hasTotalsOnly: state.hasTotalsOnly,
    mixedTypes: state.coversAll && state.reports.some((r) => r.report_type === 'pos'),
    pos, app, difference: compared(pos) - app.total, creditLeftOut: creditLeftOut(pos, app),
    unknownMethod: compared(pos) - (pos.coversAll ? pos.cash + pos.card + pos.other + (pos.credit ?? 0) : pos.card),
    records, counts, unlinked: { count: unlinked.length, total: unlinked.reduce((n, u) => n + u.amount, 0) },
    suggestions: suggestByTime(reviews.map((r) => ({ tx: r.tx!, candidates: r.candidates }))).map((s) => ({ recordId: recordOf.get(s.posId)!, unitKey: s.unitKey })),
    units: state.units, differenceReason: note?.difference_reason ?? null, differenceNotes: note?.notes ?? null,
  };
}
const minuteOf = (r: MatchRecord) => r.tx?.minutes ?? r.unit?.minutes ?? r.candidates[0]?.minutes ?? 1440;

export interface PosDay {
  day: Day;
  branchId: number;
  branchName: string;
  coversAll: boolean;
  hasTransactions: boolean;
  posTotal: number;
  appTotal: number;
  difference: number;
  unresolved: number;
  explained: boolean;
}
/** Raporu olan günler, yeniden eskiye. Listelenen günlerin sonuçları da güncellenir. */
export async function listPosDays(db: Db, limit: number, branchId?: number): Promise<{ days: PosDay[]; hasMore: boolean }> {
  const found = await db.all<{ day: Day; branch_id: number; name: string }>(
    `SELECT DISTINCT r.report_day AS day, r.branch_id, b.name FROM pos_reports r JOIN branches b ON b.id = r.branch_id
      WHERE ? IS NULL OR r.branch_id = ? ORDER BY r.report_day DESC, r.branch_id LIMIT ?`, [branchId ?? null, branchId ?? null, limit + 1]);
  const days: PosDay[] = [];
  for (const { day, branch_id, name } of found.slice(0, limit)) {
    const detail = await getDayDetail(db, day, branch_id);
    if (!detail) continue;
    days.push({
      day, branchId: branch_id, branchName: name, coversAll: detail.coversAll, hasTransactions: detail.hasTransactions, posTotal: compared(detail.pos), appTotal: detail.app.total,
      difference: detail.difference, unresolved: detail.counts.unresolved, explained: !!detail.differenceReason,
    });
  }
  return { days, hasMore: found.length > limit };
}

/* ---------- Kullanıcı kararları ---------- */

async function requireRecord(tx: Db, id: number): Promise<RecordRow & { day: Day; branch_id: number }> {
  const record = await tx.get<RecordRow & { day: Day; branch_id: number }>('SELECT * FROM reconciliation_records WHERE id = ?', [id]);
  if (!record) throw new AppError('Kayıt değişti. Liste yenilendi, tekrar seçin.', 'not_found');
  return record;
}
const requireReason = (reason: Reason) => {
  if (!REASONS.some((r) => r.value === reason)) throw new AppError('Bir neden seçin.');
};

async function linkInTx(tx: Db, recordId: number, unitKey: string, reason: Reason | null, notes?: string): Promise<{ day: Day; branch_id: number }> {
  const record = await requireRecord(tx, recordId);
  if (record.pos_transaction_id === null) throw new AppError('Yalnızca POS satırı bir uygulama kaydıyla eşleştirilebilir.');
  const row = (await tx.get<{ amount: number }>('SELECT amount FROM pos_transactions WHERE id = ?', [record.pos_transaction_id]))!;
  const units = await getUnits(tx, record.day, record.branch_id);
  const unit = units.find((u) => u.key === unitKey);
  if (!unit) throw new AppError(`Seçilen kayıt ${formatDay(record.day)} gününde artık yok.`);
  for (const other of await getRecords(tx, record.day, record.branch_id)) {
    const held = other.unit_key === null || other.id === recordId ? undefined : units.find((u) => u.key === other.unit_key);
    if (!held?.atoms.some((a) => unit.atoms.includes(a))) continue;
    if (other.is_confirmed && other.pos_transaction_id !== null) throw new AppError('Seçilen kayıt başka bir POS satırıyla eşleştirilmiş. Önce onu geri alın.');
    // Otomatik eşleşme yeniden hesaplanır; "POS'ta yok" açıklaması artık geçersizdir
    await tx.run('DELETE FROM reconciliation_records WHERE id = ?', [other.id]);
  }
  const difference = row.amount - unit.amount;
  await tx.run(
    'UPDATE reconciliation_records SET unit_key = ?, sale_id = ?, match_status = ?, amount_difference = ?, is_confirmed = 1, candidates = NULL, reason = ?, notes = ? WHERE id = ?',
    [unit.key, unit.saleId, difference ? 'amount_diff' : 'matched', difference, reason, blankToNull(notes), recordId]);
  return record;
}

/** POS satırını seçilen uygulama kaydına bağlar ve onaylar. */
export function linkRecord(db: Db, recordId: number, unitKey: string, reason: Reason | null = null, notes?: string): Promise<void> {
  return db.tx(async (tx) => {
    const { day, branch_id } = await linkInTx(tx, recordId, unitKey, reason, notes);
    await writeDay(tx, day, branch_id);
  });
}
export function linkMany(db: Db, pairs: { recordId: number; unitKey: string }[]): Promise<number> {
  return db.tx(async (tx) => {
    const days = new Map<string, { day: Day; branch_id: number }>();
    for (const pair of pairs) {
      const { day, branch_id } = await linkInTx(tx, pair.recordId, pair.unitKey, null);
      days.set(`${day}|${branch_id}`, { day, branch_id });
    }
    for (const { day, branch_id } of days.values()) await writeDay(tx, day, branch_id);
    return pairs.length;
  });
}

/** Karşılığı olmayan POS satırını aynı işlemde veresiye tahsilatı olarak yazar ve satıra bağlar. */
export function collectForRecord(db: Db, recordId: number, input: { customerId: number; method: PaymentMethod; at: number; allowCredit?: boolean }): Promise<EntryResult> {
  return db.tx(async (tx) => {
    const record = await requireRecord(tx, recordId);
    const row = record.pos_transaction_id === null ? null : await tx.get<{ amount: number; number: string | null; group: SaleMethodGroup | null }>(
      `SELECT amount, transaction_number AS number, CASE WHEN is_credit THEN 'credit' ELSE method_group END AS "group" FROM pos_transactions WHERE id = ?`, [record.pos_transaction_id]);
    if (!row || record.is_confirmed || record.match_status !== 'missing_in_app') throw new AppError('Bu POS satırı artık beklemiyor.');
    if (row.group && row.group !== methodGroup(input.method)) throw new AppError('Ödeme yöntemi POS satırıyla uyuşmuyor.');
    if (toDay(input.at) !== record.day) throw new AppError('Tahsilat, POS satırının gününe yazılmalı.');
    const entry = await collectPayment(tx, { ...input, amount: row.amount, reference: row.number ?? undefined, branchId: record.branch_id });
    const { day, branch_id } = await linkInTx(tx, recordId, `collection:${entry.id}:${methodGroup(input.method)}`, null);
    await writeDay(tx, day, branch_id);
    return entry;
  });
}

/**
 * Kaydı nedeniyle kapatır. Tutarı farklı kayıt bağlı kalır; eşleşmiş veya aday
 * bekleyen POS satırı "uygulamada karşılığı yok" olarak kapanır.
 */
export function explainRecord(db: Db, recordId: number, reason: Reason, notes?: string): Promise<void> {
  return db.tx(async (tx) => {
    requireReason(reason);
    const record = await requireRecord(tx, recordId);
    if (record.match_status === 'matched' || record.match_status === 'manual_review') {
      const row = (await tx.get<{ amount: number }>('SELECT amount FROM pos_transactions WHERE id = ?', [record.pos_transaction_id]))!;
      await tx.run(
        "UPDATE reconciliation_records SET match_status = 'missing_in_app', unit_key = NULL, sale_id = NULL, candidates = NULL, amount_difference = ? WHERE id = ?", [row.amount, recordId]);
    }
    await tx.run('UPDATE reconciliation_records SET is_confirmed = 1, reason = ?, notes = ? WHERE id = ?', [reason, blankToNull(notes), recordId]);
    await writeDay(tx, record.day, record.branch_id);
  });
}

/** Kullanıcı kararını geri alır; kayıt yeniden otomatik değerlendirilir. */
export function undoRecord(db: Db, recordId: number): Promise<void> {
  return db.tx(async (tx) => {
    const record = await requireRecord(tx, recordId);
    if (!record.is_confirmed) throw new AppError('Bu kayıtta geri alınacak bir karar yok.');
    await tx.run('DELETE FROM reconciliation_records WHERE id = ?', [recordId]);
    await writeDay(tx, record.day, record.branch_id);
  });
}

export async function saveDayNote(db: Db, day: Day, branchId: number, reason: Reason | null, notes?: string): Promise<void> {
  if (reason) requireReason(reason);
  const text = blankToNull(notes);
  if (!reason && !text) return void (await db.run('DELETE FROM reconciliation_days WHERE day = ? AND branch_id = ?', [day, branchId]));
  await db.run(
    `INSERT INTO reconciliation_days (day, branch_id, difference_reason, notes, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(day, branch_id) DO UPDATE SET difference_reason = excluded.difference_reason, notes = excluded.notes, updated_at = excluded.updated_at`,
    [day, branchId, reason, text, Date.now()]);
}
