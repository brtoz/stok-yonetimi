import type { Db, SqlValue } from '@/db/types';
import { normalizeBarcode } from '@/lib/barcode';
import { addDays, formatDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { allocate, formatMoney, formatQty, lineTotal } from '@/lib/numbers';
import { blankToNull, likePattern, searchKey } from '@/lib/text';

import { getBalance, requireActiveCustomer, settleCustomer } from './customers';
import { isMoneyMethod, type PaymentMethod, type SalePaymentMethod, type SaleStatus } from './domain';
import { getSettings } from './settings';
import { applyMovement, soldPieces } from './stock';

export interface SaleLineInput {
  productId: number;
  quantity: number;
  unitPrice: number;
  /** Satır indirimi (kuruş) */
  discount?: number;
}
export interface PaymentInput {
  /** 'credit': veresiye; en fazla bir satır olabilir ve müşteri ister */
  method: SalePaymentMethod;
  amount: number;
  /** POS slip/onay numarası; mutabakatta kesin eşleşme sağlar. */
  reference?: string;
}
export interface SaleInput {
  items: SaleLineInput[];
  /** Sepet geneli indirim (kuruş); satırlara oransal dağıtılır. */
  discount?: number;
  payments: PaymentInput[];
  note?: string;
  /** Veresiye varsa zorunlu, yoksa isteğe bağlı */
  customerId?: number | null;
  /** Verilmezse etkin şube */
  branchId?: number;
  /** Unutulan satışın yapıldığı an; verilmezse şimdi. Stok yine kayıt anında düşer. */
  at?: number;
}

export const earliestSaleDay = (now = Date.now()): Day => addDays(toDay(now), -365);
export function saleMomentError(at: number, now = Date.now()): string | null {
  if (!Number.isSafeInteger(at)) return 'Satış zamanı geçersiz.';
  if (at > now) return 'Satış zamanı şimdiden ileri olamaz.';
  return toDay(at) < earliestSaleDay(now) ? 'En fazla 1 yıl önceki bir satış eklenebilir.' : null;
}

/** Sepet toplamları; ekran ve kayıt aynı hesabı kullanır. */
export function calculateCart(items: SaleLineInput[], discount = 0) {
  const gross = items.map((i) => lineTotal(i.quantity, i.unitPrice));
  const lineNet = gross.map((g, i) => g - (items[i].discount ?? 0));
  const subtotal = gross.reduce((a, b) => a + b, 0);
  const beforeCartDiscount = lineNet.reduce((a, b) => a + b, 0);
  return { gross, lineNet, subtotal, beforeCartDiscount, discountTotal: subtotal - beforeCartDiscount + discount, total: beforeCartDiscount - discount };
}

export interface Sale {
  id: number;
  branch_id: number;
  branch_name: string;
  transaction_number: string;
  subtotal: number;
  discount_amount: number;
  total_amount: number;
  status: SaleStatus;
  note: string | null;
  sale_day: Day;
  sale_at: number;
  /** Satış sonradan girildiyse `sale_at` değerinden büyüktür */
  created_at: number;
  cancel_reason: string | null;
  cancelled_at: number | null;
  item_count: number;
  item_names: string;
  payment_methods: string;
  returned_amount: number;
  customer_id: number | null;
  customer_name: string | null;
  /** Veresiye yazılan tutar; iade ve iptal düşülmemiş */
  credit_amount: number;
}
export interface SaleItem {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  discount_amount: number;
  total_price: number;
  vat_rate: number;
  unit_cost_snapshot_x100: number;
  cost_total: number;
  returned_quantity: number;
}
export interface SalePayment {
  id: number;
  payment_method: SalePaymentMethod;
  amount: number;
  payment_reference: string | null;
}

async function nextTransactionNumber(tx: Db, day: Day): Promise<string> {
  const key = `sale:${day}`;
  await tx.run('INSERT INTO counters (key, value) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET value = value + 1', [key]);
  const { value } = (await tx.get<{ value: number }>('SELECT value FROM counters WHERE key = ?', [key]))!;
  return `S${day.replace(/-/g, '')}-${String(value).padStart(4, '0')}`;
}

export function createSale(db: Db, input: SaleInput): Promise<number> {
  return db.tx(async (tx) => {
    if (!input.items.length) throw new AppError('Sepet boş.');
    const discount = input.discount ?? 0;
    for (const item of input.items) {
      if (!Number.isSafeInteger(item.unitPrice) || item.unitPrice < 0) throw new AppError('Birim satış fiyatı geçersiz.');
      const lineDiscount = item.discount ?? 0;
      if (!Number.isSafeInteger(lineDiscount) || lineDiscount < 0 || lineDiscount > lineTotal(item.quantity, item.unitPrice)) {
        throw new AppError('Satır indirimi satır tutarını aşamaz.');
      }
    }
    const cart = calculateCart(input.items, discount);
    if (!Number.isSafeInteger(discount) || discount < 0 || discount > cart.beforeCartDiscount) throw new AppError('İndirim, sepet tutarını aşamaz.');
    if (input.payments.some((p) => !Number.isSafeInteger(p.amount) || p.amount <= 0)) throw new AppError('Ödeme tutarı geçersiz.');
    const paid = input.payments.reduce((sum, p) => sum + p.amount, 0);
    if (paid !== cart.total) throw new AppError(`Ödemeler toplamı (${formatMoney(paid)}) satış tutarına (${formatMoney(cart.total)}) eşit olmalıdır.`);
    const credit = input.payments.filter((p) => p.method === 'credit');
    if (credit.length > 1) throw new AppError('Veresiye tek satırda yazılır.');
    if (credit.length && !input.customerId) throw new AppError('Veresiye satış için müşteri seçin.', 'customer_required');
    if (input.customerId) await requireActiveCustomer(tx, input.customerId);

    const now = Date.now();
    const at = input.at ?? now;
    const wrong = saleMomentError(at, now);
    if (wrong) throw new AppError(wrong);
    const day = toDay(at);
    const branchId = input.branchId ?? (await getSettings(tx)).activeBranchId;
    const { lastId: id } = await tx.run(
      `INSERT INTO sales (branch_id, transaction_number, subtotal, discount_amount, total_amount, note, customer_id, sale_day, sale_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [branchId, await nextTransactionNumber(tx, day), cart.subtotal, cart.discountTotal, cart.total, blankToNull(input.note), input.customerId || null, day, at, now],
    );
    const shares = allocate(discount, cart.lineNet);
    for (const [index, item] of input.items.entries()) {
      const product = await tx.get<{ name: string; vat_rate: number; is_active: number }>('SELECT name, vat_rate, is_active FROM products WHERE id = ?', [item.productId]);
      if (!product) throw new AppError('Ürün bulunamadı.', 'not_found');
      if (!product.is_active) throw new AppError(`${product.name} pasif durumda, satılamaz.`);
      const movement = await applyMovement(tx, {
        productId: item.productId, branchId, type: 'sale', quantity: -item.quantity, referenceType: 'sale', referenceId: id, now,
        description: day === toDay(now) ? undefined : `${formatDay(day)} satışı, sonradan girildi`,
      });
      await tx.run(
        `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, discount_amount, total_price, vat_rate, unit_cost_snapshot_x100, cost_total)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [id, item.productId, product.name, item.quantity, item.unitPrice, (item.discount ?? 0) + shares[index],
          cart.lineNet[index] - shares[index], product.vat_rate, movement.unitCostX100, movement.costTotal],
      );
    }
    for (const p of input.payments) {
      await tx.run('INSERT INTO sale_payments (sale_id, payment_method, amount, payment_reference) VALUES (?,?,?,?)', [id, p.method, p.amount, blankToNull(p.reference)]);
    }
    if (credit.length) await settleCustomer(tx, input.customerId!);
    return id;
  });
}

/** Geçmişe satış yazmadan önce kullanıcının bilmesi gerekenler. */
export async function getBackdateWarnings(db: Db, input: { at: number; branchId: number; productIds: number[] }): Promise<{
  /** Günün arşivlenmiş gün sonu: işletme geneli, yalnız bu şube ya da yok */
  closed: 'all' | 'branch' | null;
  /** Satıştan sonra eksik sayılmış ürünler: satılan miktar sayımda zaten düşülmüş olabilir */
  counted: string[];
}> {
  const closings = await db.all<{ branch_id: number }>('SELECT DISTINCT branch_id FROM day_closings WHERE day = ? AND branch_id IN (0, ?)', [toDay(input.at), input.branchId]);
  const counted = input.productIds.length === 0 ? [] : await db.all<{ name: string }>(
    `SELECT p.name FROM products p WHERE p.id IN (${input.productIds.map(() => '?').join(',')}) AND EXISTS (
       SELECT 1 FROM stock_count_items i JOIN stock_counts c ON c.id = i.count_id
        WHERE i.product_id = p.id AND i.counted_quantity < i.system_quantity AND c.branch_id = ? AND c.created_at > ?) ORDER BY p.search_name`,
    [...input.productIds, input.branchId, input.at]);
  return { closed: closings.some((c) => c.branch_id === 0) ? 'all' : closings.length ? 'branch' : null, counted: counted.map((p) => p.name) };
}

export interface CancelResult {
  /** Veresiyesi olan satışta müşteri, yoksa null */
  customerId: number | null;
  /** İptalden sonraki bakiye; eksiyse müşteri ödediği için alacaklı kalmıştır */
  balance: number;
}
/** Satışı ters hareketlerle iptal eder; kayıt geçmişte kalır, etkisi iptal gününe yazılır. Veresiye kısmı borçtan düşer. */
export function cancelSale(db: Db, id: number, reason?: string): Promise<CancelResult> {
  return db.tx(async (tx) => {
    const sale = await tx.get<Sale>('SELECT * FROM sales WHERE id = ?', [id]);
    if (!sale) throw new AppError('Satış bulunamadı.', 'not_found');
    if (sale.status === 'cancelled') throw new AppError('Bu satış zaten iptal edilmiş.');
    if (sale.status !== 'completed') throw new AppError('İadesi olan satış iptal edilemez; kalan ürünleri iade alın.');
    const closed = await tx.get<{ name: string }>('SELECT name FROM branches WHERE id = ? AND is_active = 0', [sale.branch_id]);
    if (closed) throw new AppError(`${closed.name} şubesi kapalı. Satışı iptal etmek yerine ürünleri iade alın ya da önce şubeyi açın.`, 'closed_branch');
    const items = await tx.all<SaleItem>('SELECT * FROM sale_items WHERE sale_id = ?', [id]);
    const now = Date.now();
    const done = new Map<number, number>();
    for (const item of items) {
      const skip = done.get(item.product_id) ?? 0;
      done.set(item.product_id, skip + item.quantity);
      await applyMovement(tx, {
        productId: item.product_id, branchId: sale.branch_id, type: 'sale_cancel', quantity: item.quantity, unitCostX100: item.unit_cost_snapshot_x100, costTotal: item.cost_total,
        pieces: await soldPieces(tx, id, item.product_id, skip, item.quantity, item.unit_cost_snapshot_x100),
        referenceType: 'sale_cancel', referenceId: id, description: `${sale.transaction_number} iptali`, now,
      });
    }
    await tx.run("UPDATE sales SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, cancelled_day = ? WHERE id = ?", [
      blankToNull(reason), now, toDay(now), id,
    ]);
    const credit = await tx.get("SELECT 1 AS x FROM sale_payments WHERE sale_id = ? AND payment_method = 'credit'", [id]);
    return credit ? { customerId: sale.customer_id, balance: await settleCustomer(tx, sale.customer_id!) } : { customerId: null, balance: 0 };
  });
}

export interface ReturnInput {
  saleId: number;
  items: { saleItemId: number; quantity: number; /** false: hasarlı, tekrar satılamaz */ restockable: boolean }[];
  reason?: string;
  /** Borçtan düşülmeyen kısmın geri verildiği yöntem */
  refundMethod: PaymentMethod;
  /** İadenin borçtan düşülecek kısmı; `getReturnSplit` sınırları içinde olmalı. Verilmezse önerilen tutar */
  creditAmount?: number;
  /** Malın ve paranın geri alındığı şube; verilmezse satışın şubesi */
  branchId?: number;
}
/** Kuruş kaybı olmasın diye tutar, kümülatif iade oranlarının farkı olarak bulunur. */
export function refundShare(total: number, quantity: number, alreadyReturned: number, returning: number): number {
  return Math.round((total * (alreadyReturned + returning)) / quantity) - Math.round((total * alreadyReturned) / quantity);
}

export interface ReturnSplit {
  /** Sorulan iade tutarı */
  total: number;
  /** Satışın veresiye kısmı varsa müşterisi */
  customerId: number | null;
  /** Müşterinin iadeden önceki bakiyesi */
  balance: number;
  /** Borçtan düşülebilecek en az ve en çok tutar; kalanı para olarak geri verilir */
  min: number;
  max: number;
  suggested: number;
}
/**
 * `total` tutarındaki iadenin borç ve para olarak nasıl bölünebileceği. En fazla satışın henüz iade edilmemiş veresiyesi
 * borçtan düşülür. Satışta ödenenden fazlası, o veresiye hâlâ borç olarak duruyorsa para olarak geri verilemez.
 */
export async function getReturnSplit(db: Db, saleId: number, total: number): Promise<ReturnSplit> {
  const row = await db.get<{ customer_id: number | null; total: number; credit: number; returned: number; returned_credit: number }>(
    `SELECT s.customer_id, s.total_amount AS total, COALESCE((SELECT SUM(amount) FROM sale_payments p WHERE p.sale_id = s.id AND p.payment_method = 'credit'),0) AS credit,
            COALESCE(SUM(r.total_amount),0) AS returned, COALESCE(SUM(r.credit_amount),0) AS returned_credit
       FROM sales s LEFT JOIN sale_returns r ON r.sale_id = s.id WHERE s.id = ? GROUP BY s.id`, [saleId]);
  if (!row?.credit) return { total, customerId: null, balance: 0, min: 0, max: 0, suggested: 0 };
  const balance = await getBalance(db, row.customer_id!);
  const debt = Math.max(0, balance);
  const max = Math.min(total, row.credit - row.returned_credit);
  const moneyLeft = Math.max(0, row.total - row.credit - (row.returned - row.returned_credit));
  return { total, customerId: row.customer_id, balance, min: Math.min(max, debt, Math.max(0, total - moneyLeft)), max, suggested: Math.min(max, debt) };
}

export function createReturn(db: Db, input: ReturnInput): Promise<number> {
  return db.tx(async (tx) => {
    const sale = await tx.get<Sale>('SELECT * FROM sales WHERE id = ?', [input.saleId]);
    if (!sale) throw new AppError('Satış bulunamadı.', 'not_found');
    if (sale.status === 'cancelled') throw new AppError('İptal edilmiş satıştan iade alınamaz.');
    if (!input.items.length) throw new AppError('İade edilecek ürün seçin.');
    if (!isMoneyMethod(input.refundMethod)) throw new AppError('Para iadesi için ödeme yöntemi seçin.');
    const now = Date.now();
    const branchId = input.branchId ?? sale.branch_id;
    const { lastId: returnId } = await tx.run(
      'INSERT INTO sale_returns (branch_id, sale_id, reason, refund_method, total_amount, return_day, created_at) VALUES (?,?,?,?,0,?,?)',
      [branchId, input.saleId, blankToNull(input.reason), input.refundMethod, toDay(now), now],
    );
    let total = 0;
    for (const line of input.items) {
      const item = await tx.get<SaleItem>('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?', [line.saleItemId, input.saleId]);
      if (!item) throw new AppError('Satış satırı bulunamadı.', 'not_found');
      const left = item.quantity - item.returned_quantity;
      if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > left) {
        throw new AppError(`${item.product_name}: en fazla ${formatQty(left)} iade alınabilir.`);
      }
      const share = (value: number) => refundShare(value, item.quantity, item.returned_quantity, line.quantity);
      const amount = share(item.total_price);
      total += amount;
      await tx.run(
        'INSERT INTO sale_return_items (return_id, sale_item_id, quantity, amount, discount_amount, cost_total, restockable) VALUES (?,?,?,?,?,?,?)',
        [returnId, item.id, line.quantity, amount, share(item.discount_amount), share(item.cost_total), line.restockable ? 1 : 0],
      );
      const before = await tx.get<{ n: number }>('SELECT SUM(returned_quantity) AS n FROM sale_items WHERE sale_id = ? AND product_id = ?', [input.saleId, item.product_id]);
      await tx.run('UPDATE sale_items SET returned_quantity = returned_quantity + ? WHERE id = ?', [line.quantity, item.id]);
      if (line.restockable) {
        await applyMovement(tx, {
          productId: item.product_id, branchId, type: 'return_in', quantity: line.quantity, unitCostX100: item.unit_cost_snapshot_x100, costTotal: share(item.cost_total),
          pieces: await soldPieces(tx, input.saleId, item.product_id, before!.n, line.quantity, item.unit_cost_snapshot_x100),
          referenceType: 'sale_return', referenceId: returnId, description: `${sale.transaction_number} iadesi`, now,
        });
      }
    }
    // Yeni iade satırının tutarı henüz 0 olduğundan sınırlar önceki iadelere göre çıkar.
    const split = await getReturnSplit(tx, input.saleId, total);
    const credit = input.creditAmount ?? split.suggested;
    if (!Number.isSafeInteger(credit) || credit < split.min || credit > split.max) {
      throw new AppError(split.max === 0 ? 'Bu iadeden borca düşülecek tutar yok.' : `Borçtan düşülen tutar ${formatMoney(split.min)} ile ${formatMoney(split.max)} arasında olmalı.`, 'credit_split', { ...split });
    }
    await tx.run('UPDATE sale_returns SET total_amount = ?, credit_amount = ? WHERE id = ?', [total, credit, returnId]);
    if (credit) await settleCustomer(tx, split.customerId!);
    const open = await tx.get<{ n: number }>('SELECT COUNT(*) AS n FROM sale_items WHERE sale_id = ? AND returned_quantity < quantity', [input.saleId]);
    await tx.run('UPDATE sales SET status = ? WHERE id = ?', [open!.n === 0 ? 'returned' : 'partially_returned', input.saleId]);
    return returnId;
  });
}

const SELECT = `SELECT s.*, br.name AS branch_name,
   (SELECT COUNT(*) FROM sale_items i WHERE i.sale_id = s.id) AS item_count,
   (SELECT group_concat(product_name, ', ') FROM sale_items i WHERE i.sale_id = s.id) AS item_names,
   COALESCE((SELECT group_concat(DISTINCT payment_method) FROM sale_payments p WHERE p.sale_id = s.id), '') AS payment_methods,
   (SELECT COALESCE(SUM(total_amount),0) FROM sale_returns r WHERE r.sale_id = s.id) AS returned_amount, c.name AS customer_name,
   COALESCE((SELECT SUM(amount) FROM sale_payments p WHERE p.sale_id = s.id AND p.payment_method = 'credit'),0) AS credit_amount
  FROM sales s JOIN branches br ON br.id = s.branch_id LEFT JOIN customers c ON c.id = s.customer_id`;

export interface SaleFilter {
  range?: DayRange;
  status?: SaleStatus;
  /** Yalnızca iade alınabilecek satışlar */
  returnable?: boolean;
  /** İşlem no, ürün adı, barkod, POS slip no veya müşteri adı */
  search?: string;
  customerId?: number;
  /** Yalnızca veresiyesi olan satışlar */
  credit?: boolean;
  productId?: number;
  branchId?: number;
}
function saleWhere(filter: SaleFilter) {
  const where = ['1 = 1'];
  const params: SqlValue[] = [];
  if (filter.range) {
    where.push('s.sale_day BETWEEN ? AND ?');
    params.push(filter.range.from, filter.range.to);
  }
  if (filter.status) {
    where.push('s.status = ?');
    params.push(filter.status);
  }
  if (filter.branchId) {
    where.push('s.branch_id = ?');
    params.push(filter.branchId);
  }
  if (filter.returnable) where.push("s.status IN ('completed','partially_returned')");
  if (filter.productId) {
    where.push('EXISTS (SELECT 1 FROM sale_items i WHERE i.sale_id = s.id AND i.product_id = ?)');
    params.push(filter.productId);
  }
  if (filter.customerId) {
    where.push('s.customer_id = ?');
    params.push(filter.customerId);
  }
  if (filter.credit) where.push("EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.payment_method = 'credit')");
  const search = filter.search?.trim();
  if (search) {
    where.push(`(s.transaction_number LIKE ? ESCAPE '\\'
      OR s.customer_id IN (SELECT id FROM customers WHERE search_name LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM sale_payments p WHERE p.sale_id = s.id AND p.payment_reference LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM sale_items i JOIN products p ON p.id = i.product_id WHERE i.sale_id = s.id
           AND (p.search_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id AND b.barcode = ?))))`);
    params.push(likePattern(search), likePattern(searchKey(search)), likePattern(search), likePattern(searchKey(search)), normalizeBarcode(search));
  }
  return { sql: where.join(' AND '), params };
}

export function listSales(db: Db, filter: SaleFilter & { limit?: number; offset?: number } = {}): Promise<Sale[]> {
  const { sql, params } = saleWhere(filter);
  const order = 'ORDER BY s.sale_at DESC, s.id DESC';
  return db.all<Sale>(`${SELECT} WHERE s.id IN (SELECT s.id FROM sales s WHERE ${sql} ${order} LIMIT ? OFFSET ?) ${order}`, [...params, filter.limit ?? 100, filter.offset ?? 0]);
}
/** Filtreye uyan bütün satışların adedi ve net tutarı (iptal edilenler ve iadeler düşülmüş). */
export async function summarizeSales(db: Db, filter: SaleFilter = {}): Promise<{ count: number; total: number }> {
  const { sql, params } = saleWhere(filter);
  return (await db.get<{ count: number; total: number }>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN s.status = 'cancelled' THEN 0
        ELSE s.total_amount - (SELECT COALESCE(SUM(r.total_amount),0) FROM sale_returns r WHERE r.sale_id = s.id) END),0) AS total
       FROM sales s WHERE ${sql}`, params))!;
}
export const getSale = (db: Db, id: number) => db.get<Sale>(`${SELECT} WHERE s.id = ?`, [id]);
export const getSaleItems = (db: Db, id: number) =>
  db.all<SaleItem>('SELECT i.*, p.unit FROM sale_items i JOIN products p ON p.id = i.product_id WHERE i.sale_id = ? ORDER BY i.id', [id]);
export const getSalePayments = (db: Db, id: number) => db.all<SalePayment>('SELECT * FROM sale_payments WHERE sale_id = ? ORDER BY id', [id]);

export interface SaleReturnRow {
  return_id: number;
  sale_id: number;
  /** Malın ve paranın geri alındığı şube */
  branch_id: number;
  branch_name: string;
  transaction_number: string;
  product_name: string;
  unit: string;
  quantity: number;
  amount: number;
  restockable: number;
  reason: string | null;
  refund_method: PaymentMethod;
  /** İadenin (bütün satırlarıyla) toplamı ve borçtan düşülen kısmı; kalanı `refund_method` ile geri verildi */
  return_total: number;
  return_credit: number;
  return_day: Day;
  created_at: number;
}
export function listReturns(db: Db, filter: { saleId?: number; range?: DayRange; branchId?: number } = {}): Promise<SaleReturnRow[]> {
  const where = ['1 = 1'];
  const params: SqlValue[] = [];
  if (filter.saleId) {
    where.push('r.sale_id = ?');
    params.push(filter.saleId);
  }
  if (filter.branchId) {
    where.push('r.branch_id = ?');
    params.push(filter.branchId);
  }
  if (filter.range) {
    where.push('r.return_day BETWEEN ? AND ?');
    params.push(filter.range.from, filter.range.to);
  }
  return db.all<SaleReturnRow>(
    `SELECT r.id AS return_id, r.sale_id, r.branch_id, br.name AS branch_name, s.transaction_number, si.product_name, p.unit, ri.quantity, ri.amount, ri.restockable,
            r.reason, r.refund_method, r.total_amount AS return_total, r.credit_amount AS return_credit, r.return_day, r.created_at
       FROM sale_return_items ri JOIN sale_returns r ON r.id = ri.return_id JOIN branches br ON br.id = r.branch_id JOIN sales s ON s.id = r.sale_id
       JOIN sale_items si ON si.id = ri.sale_item_id JOIN products p ON p.id = si.product_id
      WHERE ${where.join(' AND ')} ORDER BY ri.id DESC`, params);
}
