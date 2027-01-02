import type { Db } from '@/db/types';
import { addDays, dayBounds, formatDay, isDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { formatMoney } from '@/lib/numbers';
import { blankToNull, searchKey } from '@/lib/text';

import { CUSTOMER_FACT_LABELS, isMoneyMethod, type CustomerEntryKind, type CustomerFactKind, type PaymentMethod, type SaleStatus } from './domain';
import { getSettings } from './settings';

/*
 * Veresiye defteri. Bakiye yalnızca `customer_facts` görünümünden hesaplanır: artı müşterinin borcu, eksi alacağıdır.
 * Veresiye satış, iptal ve iade `sales.ts` içinde yazılır; buradaki kayıtlar tahsilat, devir, düzeltme ve para iadesidir.
 */

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  address: string | null;
  note: string | null;
  /** null: sınır yok */
  credit_limit: number | null;
  /** Ödeme sözü verilen gün; borç kapanınca kendiliğinden silinir */
  promised_day: Day | null;
  is_active: number;
  /** Kişisel bilgileri silindiyse silinme anı */
  anonymized_at: number | null;
  created_at: number;
  updated_at: number;
  /** Artı: borçlu, eksi: alacaklı */
  balance: number;
}
export interface CustomerRow extends Customer {
  /** Ödenmemiş en eski borcun günü; borcu yoksa null */
  oldest_debt_day: Day | null;
}

/* ---------- Bakiye ---------- */

const idList = (ids: number[]) => ids.map(Number).join(',');

/** `ids` verilmezse hareketi olan bütün müşteriler */
export async function getBalances(db: Db, ids?: number[]): Promise<Map<number, number>> {
  if (ids && !ids.length) return new Map();
  const rows = await db.all<{ id: number; balance: number }>(
    `SELECT customer_id AS id, SUM(amount) AS balance FROM customer_facts ${ids ? `WHERE customer_id IN (${idList(ids)})` : ''} GROUP BY customer_id`);
  return new Map(rows.map((r) => [r.id, r.balance]));
}
export const getBalance = async (db: Db, id: number): Promise<number> => (await getBalances(db, [id])).get(id) ?? 0;

/**
 * Borçlar eskiden yeniye sıralanır, ödenen para en eskisinden başlayarak kapatır. Bir satışın iptali ve iadesi kendi
 * satışından, müşteriye geri verilen para ödediklerinden düşülür. Saklanmaz, her seferinde hesaplanır.
 */
const openDebtSql = (ids?: number[]) => `
  WITH net AS (
    SELECT customer_id, source, origin_id, MIN(day) AS day, MIN(at) AS at, MAX(kind = 'payback') AS payback, SUM(amount) AS amount
      FROM customer_facts ${ids ? `WHERE customer_id IN (${idList(ids)})` : ''} GROUP BY customer_id, source, origin_id HAVING SUM(amount) <> 0),
  paid AS (
    SELECT customer_id, -SUM(CASE WHEN amount < 0 OR payback THEN amount ELSE 0 END) AS amount, MAX(CASE WHEN payback THEN origin_id END) AS payback_id FROM net GROUP BY customer_id),
  debts AS (
    SELECT *, SUM(amount) OVER (PARTITION BY customer_id ORDER BY day, at, source, origin_id ROWS UNBOUNDED PRECEDING) AS upto FROM net WHERE amount > 0 AND NOT payback),
  open_debts AS (
    SELECT d.customer_id, d.source, d.origin_id, d.day, d.at, d.amount, MIN(d.amount, d.upto - p.amount) AS open FROM debts d JOIN paid p ON p.customer_id = d.customer_id WHERE d.upto > p.amount
    UNION ALL
    SELECT p.customer_id, 'entry', p.payback_id, n.day, n.at, n.amount, -p.amount FROM paid p JOIN net n ON n.source = 'entry' AND n.origin_id = p.payback_id WHERE p.amount < 0)`;

export interface OpenDebt { source: 'sale' | 'entry'; /** Satışın ya da veresiye kaydının kimliği */ origin_id: number; day: Day; amount: number; /** Henüz ödenmemiş kısmı */ open: number }
/** Kapanmamış borçlar, en eskisi başta; toplamları bakiyeye eşittir. Bakiye eksi ya da sıfırsa boştur. */
export const getOpenDebts = (db: Db, customerId: number) =>
  db.all<OpenDebt>(`${openDebtSql([customerId])} SELECT source, origin_id, day, amount, open FROM open_debts ORDER BY day, at, source, origin_id`);

async function getOldestDays(db: Db, ids: number[]): Promise<Map<number, Day>> {
  if (!ids.length) return new Map();
  const rows = await db.all<{ id: number; day: Day }>(`${openDebtSql(ids)} SELECT customer_id AS id, MIN(day) AS day FROM open_debts GROUP BY customer_id`);
  return new Map(rows.map((r) => [r.id, r.day]));
}

/** Ödenmemiş borcun yaşı: 0-30, 31-60, 61-90 ve 90 günden eski kısımlar; toplamları müşterinin borcudur. */
export type DebtAges = [number, number, number, number];
export async function getDebtAges(db: Db, today: Day = toDay()): Promise<Map<number, DebtAges>> {
  const rows = await db.all<{ id: number; age: number; open: number }>(
    `${openDebtSql()} SELECT id, CASE WHEN days <= 30 THEN 0 WHEN days <= 60 THEN 1 WHEN days <= 90 THEN 2 ELSE 3 END AS age, SUM(open) AS open
       FROM (SELECT customer_id AS id, open, julianday(?) - julianday(day) AS days FROM open_debts) GROUP BY id, age`, [today]);
  const ages = new Map<number, DebtAges>();
  for (const r of rows) {
    const own: DebtAges = ages.get(r.id) ?? [0, 0, 0, 0];
    own[r.age] = r.open;
    ages.set(r.id, own);
  }
  return ages;
}

/* ---------- Müşteriler ---------- */

const COLUMNS = 'id, name, phone, address, note, credit_limit, promised_day, is_active, anonymized_at, created_at, updated_at';
const isOverLimit = (c: Pick<Customer, 'balance' | 'credit_limit'>) => c.credit_limit !== null && c.balance > c.credit_limit;
const isPromisePassed = (c: Pick<Customer, 'balance' | 'promised_day'>, today: Day = toDay()) => c.balance > 0 && c.promised_day !== null && c.promised_day < today;

/** Başındaki 0 ve 90 yazılsa da yazılmasa da aynı numara bulunur. */
const phoneKey = (text: string) => text.replace(/\D/g, '').replace(/^(?:0{0,2}90(?=\d{10}$)|0+)/, '');

export type CustomerFilter = 'debt' | 'credit' | 'limit' | 'promise';
export type CustomerSort = 'balance' | 'name' | 'oldest';
export interface CustomerQuery {
  /** Ad veya telefon */
  search?: string;
  /** debt: borçlu, credit: alacaklı, limit: sınırı aşan, promise: ödeme sözü geçen */
  filter?: CustomerFilter;
  /** balance: borcu çok olan, oldest: borcu en eski olan başta */
  sort?: CustomerSort;
  /** Yalnızca arşivdekiler; verilmezse yalnızca arşivde olmayanlar */
  archived?: boolean;
  limit?: number;
  offset?: number;
}
export async function listCustomers(db: Db, { search = '', filter, sort = 'name', archived = false, limit = -1, offset = 0 }: CustomerQuery = {}): Promise<CustomerRow[]> {
  const customers = await db.all<Customer>(`SELECT ${COLUMNS} FROM customers WHERE is_active = ?`, [archived ? 0 : 1]);
  const balances = await getBalances(db);
  const words = searchKey(search).split(' ').filter(Boolean);
  const digits = /^[\d\s()+./-]+$/.test(search.trim()) ? phoneKey(search) : '';
  const today = toDay();
  const found = customers.map((c) => ({ ...c, balance: balances.get(c.id) ?? 0, key: searchKey(c.name) })).filter((c) => {
    if (words.length && !words.every((w) => c.key.includes(w)) && !(digits && phoneKey(c.phone ?? '').includes(digits))) return false;
    return filter === undefined || (filter === 'debt' ? c.balance > 0 : filter === 'credit' ? c.balance < 0 : filter === 'limit' ? isOverLimit(c) : isPromisePassed(c, today));
  });
  const page = <T>(rows: T[]) => rows.slice(offset, limit < 0 ? undefined : offset + limit);
  const byName = (a: { key: string; id: number }, b: { key: string; id: number }) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id - b.id);
  const oldest = sort === 'oldest' ? await getOldestDays(db, found.filter((c) => c.balance > 0).map((c) => c.id)) : null;
  const age = (c: Customer) => oldest!.get(c.id) ?? '9999';
  const rows = page(found.sort((a, b) => (sort === 'balance' ? b.balance - a.balance : oldest ? age(a).localeCompare(age(b)) : 0) || byName(a, b)));
  const days = oldest ?? await getOldestDays(db, rows.filter((c) => c.balance > 0).map((c) => c.id));
  return rows.map(({ key: _key, ...c }) => ({ ...c, oldest_debt_day: days.get(c.id) ?? null }));
}

export interface CustomerDetail extends CustomerRow {
  /** İade ve iptaller düşülmüş alışveriş; veresiye olmayan satışlar da dahildir */
  sale_count: number;
  sale_total: number;
  last_sale_at: number | null;
  /** İade ve iptaller düşülmüş veresiye tutarı */
  credit_total: number;
  /** İptaller düşülmüş tahsilat */
  collected_total: number;
  last_collection_at: number | null;
}
export async function getCustomer(db: Db, id: number): Promise<CustomerDetail | null> {
  const customer = await db.get<Omit<Customer, 'balance'>>(`SELECT ${COLUMNS} FROM customers WHERE id = ?`, [id]);
  if (!customer) return null;
  const facts = (await db.get<{ balance: number; credit_total: number; collected_total: number }>(
    `SELECT COALESCE(SUM(amount),0) AS balance, COALESCE(SUM(CASE WHEN source = 'sale' THEN amount END),0) AS credit_total,
            COALESCE(-SUM(CASE WHEN kind IN ('collection','collection_cancel') THEN amount END),0) AS collected_total
       FROM customer_facts WHERE customer_id = ?`, [id]))!;
  const sales = (await db.get<{ sale_count: number; sale_total: number; last_sale_at: number | null; last_collection_at: number | null }>(
    `SELECT COUNT(*) AS sale_count, COALESCE(SUM(s.total_amount - (SELECT COALESCE(SUM(r.total_amount),0) FROM sale_returns r WHERE r.sale_id = s.id)),0) AS sale_total, MAX(s.sale_at) AS last_sale_at,
            (SELECT MAX(at) FROM customer_entries e WHERE e.customer_id = ?1 AND e.kind = 'collection' AND e.cancelled_at IS NULL) AS last_collection_at
       FROM sales s WHERE s.customer_id = ?1 AND s.status <> 'cancelled'`, [id]))!;
  return { ...customer, ...facts, ...sales, oldest_debt_day: (await getOldestDays(db, [id])).get(id) ?? null };
}

export interface CustomerInput {
  name: string;
  phone?: string | null;
  address?: string | null;
  note?: string | null;
  creditLimit?: number | null;
  promisedDay?: Day | null;
}
const requireCustomer = async (tx: Db, id: number) => {
  const customer = await tx.get<Omit<Customer, 'balance'>>(`SELECT ${COLUMNS} FROM customers WHERE id = ?`, [id]);
  if (!customer) throw new AppError('Müşteri bulunamadı.', 'not_found');
  return customer;
};
/** Yeni kayıt yazılabilecek müşteri */
export async function requireActiveCustomer(tx: Db, id: number) {
  const customer = await requireCustomer(tx, id);
  if (!customer.is_active) throw new AppError(`${customer.name} arşivde. Önce arşivden çıkarın.`, 'archived');
  return customer;
}
function checkPromise(day: Day | null, current: Day | null): void {
  if (day === null || day === current) return;
  if (!isDay(day)) throw new AppError('Ödeme sözü günü geçersiz.');
  if (day < toDay()) throw new AppError('Ödeme sözü bugün ya da sonrası için olabilir.');
}

/** Yeni müşteri açar ya da `id` verilirse günceller. Aynı adlı kayıt engellenmez; ekran `findSimilarCustomers` ile uyarır. */
export function saveCustomer(db: Db, input: CustomerInput, id?: number): Promise<number> {
  return db.tx(async (tx) => {
    const name = input.name.replace(/\s+/g, ' ').trim();
    if (!name) throw new AppError('Müşteri adı boş bırakılamaz.');
    const limit = input.creditLimit ?? null;
    if (limit !== null && (!Number.isSafeInteger(limit) || limit < 0)) throw new AppError('Veresiye sınırı geçersiz.');
    const promised = input.promisedDay || null;
    checkPromise(promised, id ? (await requireActiveCustomer(tx, id)).promised_day : null);
    const now = Date.now();
    const values = [name, searchKey(name), blankToNull(input.phone), blankToNull(input.address), blankToNull(input.note), limit, promised, now];
    if (id) {
      await tx.run('UPDATE customers SET name = ?, search_name = ?, phone = ?, address = ?, note = ?, credit_limit = ?, promised_day = ?, updated_at = ? WHERE id = ?', [...values, id]);
      return id;
    }
    return (await tx.run('INSERT INTO customers (name, search_name, phone, address, note, credit_limit, promised_day, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)', [...values, now])).lastId;
  });
}
/** Aynı adı ya da telefonu taşıyan, arşivde olmayan müşteriler */
export async function findSimilarCustomers(db: Db, { name, phone }: { name: string; phone?: string | null }, exceptId?: number): Promise<Pick<Customer, 'id' | 'name' | 'phone'>[]> {
  const key = searchKey(name);
  const number = phoneKey(phone ?? '');
  const rows = await db.all<Pick<Customer, 'id' | 'name' | 'phone'>>('SELECT id, name, phone FROM customers WHERE is_active = 1 ORDER BY id');
  return rows.filter((c) => c.id !== exceptId && ((key && searchKey(c.name) === key) || (number.length >= 7 && phoneKey(c.phone ?? '') === number)));
}
export function setPromisedDay(db: Db, id: number, day: Day | null): Promise<void> {
  return db.tx(async (tx) => {
    checkPromise(day, (await requireActiveCustomer(tx, id)).promised_day);
    await tx.run('UPDATE customers SET promised_day = ?, updated_at = ? WHERE id = ?', [day, Date.now(), id]);
  });
}

async function requireZeroBalance(tx: Db, id: number, action: string): Promise<void> {
  const balance = await getBalance(tx, id);
  if (balance) throw new AppError(`${action} için bakiye sıfır olmalı. ${balance > 0 ? 'Kalan borç' : 'Müşterinin alacağı'} ${formatMoney(Math.abs(balance))}.`, 'has_balance', { balance });
}
/** Müşteri listeden kalkar, geçmişi durur. Yalnızca bakiyesi sıfırken yapılabilir. */
export function archiveCustomer(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    await requireCustomer(tx, id);
    await requireZeroBalance(tx, id, 'Arşivlemek');
    await tx.run('UPDATE customers SET is_active = 0, promised_day = NULL, updated_at = ? WHERE id = ?', [Date.now(), id]);
  });
}
export function unarchiveCustomer(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    if ((await requireCustomer(tx, id)).anonymized_at) throw new AppError('Kişisel bilgileri silinmiş müşteri arşivden çıkarılamaz. Yeni müşteri ekleyin.');
    await tx.run('UPDATE customers SET is_active = 1, updated_at = ? WHERE id = ?', [Date.now(), id]);
  });
}
/** Kişisel bilgileri geri alınamayacak şekilde siler ve müşteriyi arşivler; tutarlar ve satışlar durur. */
export function anonymizeCustomer(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    await requireCustomer(tx, id);
    await requireZeroBalance(tx, id, 'Kişisel bilgileri silmek');
    const name = `Silinen müşteri #${id}`;
    const now = Date.now();
    await tx.run(
      'UPDATE customers SET name = ?, search_name = ?, phone = NULL, address = NULL, note = NULL, credit_limit = NULL, promised_day = NULL, is_active = 0, anonymized_at = ?, updated_at = ? WHERE id = ?',
      [name, searchKey(name), now, now, id]);
    await tx.run('UPDATE customer_entries SET note = NULL, cancel_reason = NULL WHERE customer_id = ?', [id]);
  });
}

/**
 * Bakiyeyi değiştiren her yazmadan sonra çağrılır ve yeni bakiyeyi döner. Borç kapandıysa ödeme sözü silinir;
 * arşivdeki müşterinin bakiyesi yeniden oluştuysa (eski satışın iptali) listede görünsün diye arşivden çıkar.
 * Kişisel bilgileri silinmiş müşteri, bu bakiyesi kapanınca arşive döner.
 */
export async function settleCustomer(tx: Db, id: number): Promise<number> {
  const balance = await getBalance(tx, id);
  if (balance <= 0) await tx.run('UPDATE customers SET promised_day = NULL WHERE id = ? AND promised_day IS NOT NULL', [id]);
  if (balance) await tx.run('UPDATE customers SET is_active = 1 WHERE id = ? AND is_active = 0', [id]);
  else await tx.run('UPDATE customers SET is_active = 0 WHERE id = ? AND anonymized_at IS NOT NULL', [id]);
  return balance;
}

/** `amount` kadar yeni veresiyeden sonraki bakiye ve sınırı aşan kısmı (aşmıyorsa 0). Sınır engellemez, ekran onay ister. */
export function creditAfter(customer: Pick<Customer, 'balance' | 'credit_limit'>, amount: number): { balance: number; overLimit: number } {
  const balance = customer.balance + amount;
  return { balance, overLimit: amount > 0 && customer.credit_limit !== null ? Math.max(0, balance - customer.credit_limit) : 0 };
}

/* ---------- Tahsilat, devir, düzeltme, para iadesi ---------- */

export interface EntryResult { id: number; /** Kayıttan sonraki bakiye */ balance: number }
interface MoneyInput { customerId: number; amount: number; method: PaymentMethod; /** POS slip no */ reference?: string; note?: string; /** Verilmezse etkin şube */ branchId?: number; /** Verilmezse şimdi */ at?: number }
interface NewEntry { customerId: number; kind: CustomerEntryKind; amount: number; method?: PaymentMethod; reference?: string; note?: string; branchId?: number; at?: number }

export function entryMomentError(at: number, now = Date.now()): string | null {
  if (!Number.isSafeInteger(at)) return 'Zaman geçersiz.';
  if (at > now) return 'Zaman şimdiden ileri olamaz.';
  return toDay(at) < addDays(toDay(now), -365) ? 'En fazla 1 yıl önceki bir kayıt eklenebilir.' : null;
}
const checkAmount = (amount: number) => {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError('Tutar geçersiz.');
};
async function addEntry(tx: Db, e: NewEntry): Promise<EntryResult> {
  const now = Date.now();
  const at = e.at ?? now;
  const branchId = e.branchId ?? (await getSettings(tx)).activeBranchId;
  const branch = await tx.get<{ name: string; is_active: number }>('SELECT name, is_active FROM branches WHERE id = ?', [branchId]);
  if (!branch?.is_active) throw new AppError(branch ? `${branch.name} şubesi kapalı.` : 'Şube bulunamadı.', 'closed_branch');
  const { lastId: id } = await tx.run(
    'INSERT INTO customer_entries (customer_id, kind, amount, payment_method, payment_reference, note, branch_id, day, at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [e.customerId, e.kind, e.amount, e.method ?? null, blankToNull(e.reference), blankToNull(e.note), branchId, toDay(at), at, now]);
  return { id, balance: await settleCustomer(tx, e.customerId) };
}
const moneyEntry = (tx: Db, kind: 'collection' | 'payback', { at, method, ...input }: MoneyInput) => {
  const wrong = at === undefined ? null : entryMomentError(at);
  if (wrong) throw new AppError(wrong);
  if (!isMoneyMethod(method)) throw new AppError('Ödeme yöntemi seçin.');
  return addEntry(tx, { ...input, at, method, kind, amount: kind === 'collection' ? -input.amount : input.amount });
};

/** Borca karşılık alınan para. Borçtan fazlası, `allowCredit` verilmedikçe `over_debt` hatasıyla reddedilir. */
export function collectPayment(db: Db, { allowCredit, ...input }: MoneyInput & { allowCredit?: boolean }): Promise<EntryResult> {
  return db.tx(async (tx) => {
    checkAmount(input.amount);
    await requireActiveCustomer(tx, input.customerId);
    const balance = await getBalance(tx, input.customerId);
    if (!allowCredit && input.amount > Math.max(0, balance)) {
      throw new AppError(balance > 0 ? `Tutar borçtan fazla. Kalan borç ${formatMoney(balance)}.` : 'Müşterinin borcu yok.', 'over_debt', { balance });
    }
    return moneyEntry(tx, 'collection', input);
  });
}
/** Alacaklı müşteriye geri verilen para; alacağından fazla olamaz. */
export function payBack(db: Db, input: MoneyInput): Promise<EntryResult> {
  return db.tx(async (tx) => {
    checkAmount(input.amount);
    await requireActiveCustomer(tx, input.customerId);
    const balance = await getBalance(tx, input.customerId);
    if (input.amount > -balance) {
      throw new AppError(balance < 0 ? `En fazla ${formatMoney(-balance)} geri verilebilir.` : 'Müşterinin alacağı yok.', 'over_credit', { balance });
    }
    return moneyEntry(tx, 'payback', input);
  });
}
/** Kâğıt defterden devreden borç. `day` borcun yaşını belirler; kasaya ve ciroya girmez. */
export function addOpeningDebt(db: Db, { day, ...input }: { customerId: number; amount: number; day?: Day; note?: string; branchId?: number }): Promise<EntryResult> {
  return db.tx(async (tx) => {
    checkAmount(input.amount);
    await requireActiveCustomer(tx, input.customerId);
    const today = toDay();
    if (day !== undefined && (!isDay(day) || day > today || day < '2000-01-01')) throw new AppError('Devir günü geçersiz; gelecekte olamaz.');
    return addEntry(tx, { ...input, kind: 'opening', at: !day || day === today ? undefined : dayBounds(day).start + 12 * 36e5 });
  });
}
/** Elle düzeltme: eksi tutar borcu azaltır (borç silme), artı tutar artırır. Neden zorunludur, para hareketi değildir. */
export function correctBalance(db: Db, { reason, allowCredit, ...input }: { customerId: number; amount: number; reason: string; branchId?: number; allowCredit?: boolean }): Promise<EntryResult> {
  return db.tx(async (tx) => {
    checkAmount(Math.abs(input.amount));
    if (!reason.trim()) throw new AppError('Düzeltmenin nedenini yazın.');
    await requireActiveCustomer(tx, input.customerId);
    const balance = await getBalance(tx, input.customerId);
    if (!allowCredit && input.amount < 0 && -input.amount > Math.max(0, balance)) {
      throw new AppError(balance > 0 ? `Silinecek tutar borçtan fazla. Kalan borç ${formatMoney(balance)}.` : 'Müşterinin borcu yok.', 'over_debt', { balance });
    }
    return addEntry(tx, { ...input, kind: 'correction', note: reason });
  });
}

/** Kaydı iptal eder; ters etkisi bugüne yazılır, kaydın kendi günü değişmez. */
export function cancelEntry(db: Db, id: number, reason?: string): Promise<EntryResult> {
  return db.tx(async (tx) => {
    const entry = await tx.get<{ customer_id: number; kind: CustomerEntryKind; payment_method: string | null; cancelled_at: number | null; branch: string; open: number }>(
      'SELECT e.customer_id, e.kind, e.payment_method, e.cancelled_at, b.name AS branch, b.is_active AS open FROM customer_entries e JOIN branches b ON b.id = e.branch_id WHERE e.id = ?', [id]);
    if (!entry) throw new AppError('Kayıt bulunamadı.', 'not_found');
    if (entry.cancelled_at) throw new AppError('Bu kayıt zaten iptal edilmiş.');
    // Ters kayıt o şubenin kasasına yazılır; kapalı şubenin gün sonu alınmaz.
    if (entry.payment_method && !entry.open) throw new AppError(`${entry.branch} şubesi kapalı. Önce şubeyi açın ya da bakiyeyi düzeltme ile değiştirin.`, 'closed_branch');
    const now = Date.now();
    await tx.run('UPDATE customer_entries SET cancelled_day = ?, cancelled_at = ?, cancel_reason = ? WHERE id = ?', [toDay(now), now, blankToNull(reason), id]);
    return { id, balance: await settleCustomer(tx, entry.customer_id) };
  });
}

/* ---------- Hesap hareketleri ---------- */

export interface LedgerRow {
  kind: CustomerFactKind;
  /** sale/cancel: satış, return: iade, diğerleri: veresiye kaydı kimliği; `kind` ile birlikte benzersizdir */
  ref_id: number;
  sale_id: number | null;
  day: Day;
  at: number;
  /** Borca etkisi: artı borç, eksi ödeme */
  amount: number;
  /** Bu satırdan sonraki bakiye */
  balance: number;
  payment_method: PaymentMethod | null;
  payment_reference: string | null;
  branch_id: number;
  branch_name: string;
  /** Kayıt notu ya da düzeltme nedeni; iptal satırında iptal nedeni */
  note: string | null;
  transaction_number: string | null;
  /** Satıştaki ürün adları */
  items: string | null;
  /** Satışın tamamı; veresiye kısmından büyük olabilir */
  sale_total: number | null;
  sale_status: SaleStatus | null;
  /** Asıl satırda: kayıt sonradan iptal edildi */
  cancelled: number;
}
/** Aynı anda yazılanlarda borç, ödemeden önce gelir. */
const orderBy = (direction: 'ASC' | 'DESC', table = '') => ['day', 'at', 'seq', `${table}amount < 0`, 'kind', 'ref_id'].map((c) => `${c.startsWith(table) ? '' : table}${c} ${direction}`).join();
const ledgerSql = (where: string, order: string) => `
  SELECT f.kind, f.ref_id, s.id AS sale_id, f.day, f.at, f.amount, f.balance, f.payment_method, f.payment_reference, f.branch_id, b.name AS branch_name,
         CASE f.source WHEN 'sale' THEN CASE f.kind WHEN 'sale' THEN s.note WHEN 'cancel' THEN s.cancel_reason ELSE (SELECT reason FROM sale_returns r WHERE r.id = f.ref_id) END
           ELSE CASE f.seq WHEN 0 THEN e.note ELSE e.cancel_reason END END AS note,
         s.transaction_number, (SELECT group_concat(product_name, ', ') FROM sale_items i WHERE i.sale_id = s.id) AS items, s.total_amount AS sale_total, s.status AS sale_status,
         f.seq = 0 AND (e.cancelled_at IS NOT NULL OR COALESCE(s.status, '') = 'cancelled') AS cancelled
    FROM (SELECT * FROM (SELECT *, SUM(amount) OVER (ORDER BY ${orderBy('ASC')} ROWS UNBOUNDED PRECEDING) AS balance FROM customer_facts WHERE customer_id = ?) ${where}) f
    JOIN branches b ON b.id = f.branch_id LEFT JOIN sales s ON f.source = 'sale' AND s.id = f.origin_id LEFT JOIN customer_entries e ON f.source = 'entry' AND e.id = f.origin_id
   ORDER BY ${order}`;

/** Yeniden eskiye hareketler ve her birinden sonraki bakiye */
export const listLedger = (db: Db, customerId: number, { limit = 50, offset = 0 }: { limit?: number; offset?: number } = {}) =>
  db.all<LedgerRow>(ledgerSql(`ORDER BY ${orderBy('DESC')} LIMIT ? OFFSET ?`, orderBy('DESC', 'f.')), [customerId, limit, offset]);

export interface Statement {
  customer: CustomerDetail;
  range: DayRange;
  /** Aralıktan önceki bakiye */
  opening: number;
  closing: number;
  /** Aralıkta borcu artıran ve azaltan tutarlar (ikisi de artı) */
  debit: number;
  credit: number;
  /** Eskiden yeniye */
  rows: LedgerRow[];
}
export async function getStatement(db: Db, customerId: number, range: DayRange): Promise<Statement | null> {
  const customer = await getCustomer(db, customerId);
  if (!customer) return null;
  const { opening } = (await db.get<{ opening: number }>('SELECT COALESCE(SUM(amount),0) AS opening FROM customer_facts WHERE customer_id = ? AND day < ?', [customerId, range.from]))!;
  const rows = await db.all<LedgerRow>(ledgerSql('WHERE day BETWEEN ? AND ?', orderBy('ASC', 'f.')), [customerId, range.from, range.to]);
  const debit = rows.reduce((sum, r) => sum + Math.max(0, r.amount), 0);
  const credit = rows.reduce((sum, r) => sum + Math.max(0, -r.amount), 0);
  return { customer, range, opening, closing: opening + debit - credit, debit, credit, rows };
}
export const ledgerTitle = (row: Pick<LedgerRow, 'kind' | 'amount'>): string => (row.kind === 'correction' && row.amount < 0 ? 'Borç silme' : CUSTOMER_FACT_LABELS[row.kind]);

/* ---------- Toplamlar ve ödeme sözleri ---------- */

export interface Receivables {
  debt: number;
  debtors: number;
  /** Müşterilerin dükkândan alacağı (artı tutar) */
  credit: number;
  creditors: number;
  overLimit: number;
  promisePassed: number;
}
/** İşletme geneli veresiye durumu. */
export async function getReceivables(db: Db): Promise<Receivables> {
  const balances = await getBalances(db);
  const rows = await db.all<Pick<Customer, 'id' | 'credit_limit' | 'promised_day'>>('SELECT id, credit_limit, promised_day FROM customers');
  const today = toDay();
  const result: Receivables = { debt: 0, debtors: 0, credit: 0, creditors: 0, overLimit: 0, promisePassed: 0 };
  for (const { id, ...c } of rows) {
    const row = { ...c, balance: balances.get(id) ?? 0 };
    if (row.balance > 0) { result.debt += row.balance; result.debtors++; }
    if (row.balance < 0) { result.credit -= row.balance; result.creditors++; }
    if (isOverLimit(row)) result.overLimit++;
    if (isPromisePassed(row, today)) result.promisePassed++;
  }
  return result;
}

/** Borcu süren müşterilerin ödeme sözleri, güne göre */
export async function getPromises(db: Db): Promise<{ day: Day; customers: number }[]> {
  const rows = await db.all<{ id: number; day: Day }>('SELECT id, promised_day AS day FROM customers WHERE promised_day IS NOT NULL ORDER BY promised_day');
  const balances = await getBalances(db, rows.map((r) => r.id));
  const days = new Map<Day, number>();
  for (const { id, day } of rows) if ((balances.get(id) ?? 0) > 0) days.set(day, (days.get(day) ?? 0) + 1);
  return [...days].map(([day, customers]) => ({ day, customers }));
}
/** Kilit ekranında da görünebilir; ad ve tutar yazmaz. */
export const promiseMessage = (day: Day) =>
  ({ title: 'Ödeme sözünün günü geçti', body: `Söz verilen gün ${formatDay(day)}. Veresiye defterinden kontrol edin.` });
