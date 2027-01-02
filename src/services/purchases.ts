import type { Db, SqlValue } from '@/db/types';
import { isDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { lineTotal, QTY } from '@/lib/numbers';
import { blankToNull } from '@/lib/text';

import { isMoneyMethod, type PaymentMethod } from './domain';
import { MANUAL_PRICE_SOURCES, recordPrice } from './products';
import { getSettings } from './settings';
import { applyMovement, getBranchStock, singlePiece } from './stock';

export type PaymentState = 'paid' | 'partial' | 'unpaid';
export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = { paid: 'Ödendi', partial: 'Kısmi ödendi', unpaid: 'Ödenmedi' };

export interface Purchase {
  id: number;
  branch_id: number;
  branch_name: string;
  supplier_id: number | null;
  supplier_name: string | null;
  invoice_number: string | null;
  total_amount: number;
  paid_amount: number;
  payment_method: PaymentMethod;
  description: string | null;
  status: 'completed' | 'cancelled';
  purchase_day: Day;
  cancelled_at: number | null;
  created_at: number;
  item_count: number;
  /** Liste için "Çikolata, Cips…" */
  item_names: string;
}
export interface PurchaseItem {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  quantity: number;
  unit_price: number;
  total_price: number;
  batch_number: string | null;
  expiry_date: Day | null;
}
export const paymentState = (p: Pick<Purchase, 'total_amount' | 'paid_amount'>): PaymentState =>
  p.paid_amount >= p.total_amount ? 'paid' : p.paid_amount > 0 ? 'partial' : 'unpaid';

export interface PurchaseInput {
  /** `totalPrice`: faturadaki satır toplamı; birim fiyat kuruşa yuvarlandığında tutar buradan alınır. */
  items: { productId: number; quantity: number; unitPrice: number; totalPrice?: number; expiryDate?: Day | null; batchNumber?: string | null }[];
  /** Verilmezse etkin şube */
  branchId?: number;
  supplierId?: number | null;
  invoiceNumber?: string;
  paymentMethod: PaymentMethod;
  /** Verilmezse tamamı ödenmiş sayılır. */
  paidAmount?: number;
  day?: Day;
  description?: string;
}

const itemTotal = (i: PurchaseInput['items'][number]): number => i.totalPrice ?? lineTotal(i.quantity, i.unitPrice);
/** Alışta ve iptalinde aynı birim maliyet kullanılır. */
const unitCostX100 = (quantity: number, unitPrice: number, total: number): number =>
  total === lineTotal(quantity, unitPrice) ? unitPrice * 100 : Math.round((total * QTY * 100) / quantity);

export function createPurchase(db: Db, input: PurchaseInput): Promise<number> {
  return db.tx(async (tx) => {
    if (!input.items.length) throw new AppError('Alışa en az bir ürün ekleyin.');
    if (input.items.some((i) => !Number.isSafeInteger(i.unitPrice) || i.unitPrice < 0)) throw new AppError('Birim alış fiyatı geçersiz.');
    // Birim fiyat en çok yarım kuruş yuvarlanır; toplam bundan fazla sapamaz.
    if (input.items.some((i) => i.totalPrice !== undefined
      && (!Number.isSafeInteger(i.totalPrice) || Math.abs(i.totalPrice * QTY - i.quantity * i.unitPrice) > i.quantity / 2 + QTY / 2))) {
      throw new AppError('Satır toplamı miktar ve birim fiyatla uyuşmuyor.');
    }
    if (!isMoneyMethod(input.paymentMethod)) throw new AppError('Ödeme yöntemi seçin.');
    const day = input.day ?? toDay();
    if (!isDay(day) || day > toDay()) throw new AppError('Alış tarihi bugünden ileri olamaz.');
    const total = input.items.reduce((sum, i) => sum + itemTotal(i), 0);
    const paid = input.paidAmount ?? total;
    if (!Number.isSafeInteger(paid) || paid < 0 || paid > total) throw new AppError('Ödenen tutar 0 ile toplam tutar arasında olmalıdır.');
    const invoice = blankToNull(input.invoiceNumber);
    const branchId = input.branchId ?? (await getSettings(tx)).activeBranchId;
    if (invoice && input.supplierId) {
      const same = await tx.get(
        "SELECT id FROM purchases WHERE supplier_id = ? AND invoice_number = ? AND status = 'completed'", [input.supplierId, invoice]);
      if (same) throw new AppError('Bu tedarikçinin aynı numaralı faturası zaten kayıtlı.', 'duplicate');
    }

    const { lastId: id } = await tx.run(
      `INSERT INTO purchases (branch_id, supplier_id, invoice_number, total_amount, paid_amount, payment_method, description, purchase_day, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [branchId, input.supplierId ?? null, invoice, total, paid, input.paymentMethod, blankToNull(input.description), day, Date.now()],
    );
    for (const item of input.items) {
      const cost = unitCostX100(item.quantity, item.unitPrice, itemTotal(item));
      await applyMovement(tx, {
        productId: item.productId, branchId, type: 'purchase', quantity: item.quantity, unitCostX100: cost, pieces: [singlePiece(item.quantity, cost, item)],
        referenceType: 'purchase', referenceId: id,
      });
      const product = (await tx.get<{ name: string; purchase_price: number }>('SELECT name, purchase_price FROM products WHERE id = ?', [item.productId]))!;
      await tx.run('INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit_price, total_price, batch_number, expiry_date) VALUES (?,?,?,?,?,?,?,?)', [
        id, item.productId, product.name, item.quantity, item.unitPrice, itemTotal(item), blankToNull(item.batchNumber), item.expiryDate || null,
      ]);
      // Bedelsiz mal (mal fazlası) ortalama maliyeti düşürür ama alış fiyatı değildir.
      if (item.unitPrice === 0) continue;
      // Geç girilen eski tarihli fatura, daha yeni bir alışın fiyatını ezmez.
      const newer = await tx.get(
        `SELECT 1 AS x FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
          WHERE i.product_id = ? AND i.unit_price > 0 AND p.status = 'completed' AND p.purchase_day > ? LIMIT 1`, [item.productId, day]);
      if (newer) continue;
      await recordPrice(tx, item.productId, 'purchase', product.purchase_price, item.unitPrice, `Alış #${id}`);
      await tx.run('UPDATE products SET purchase_price = ?, updated_at = ? WHERE id = ?', [item.unitPrice, Date.now(), item.productId]);
    }
    return id;
  });
}

/**
 * Alınan malın bir kısmı hâlâ başka şubedeyse, bu şubede duran başka partiler onun yerine silinmesin.
 * Kaldığı şubeden geri aktarılınca iptal edilebilir.
 */
async function assertNotMoved(tx: Db, id: number, branchId: number): Promise<void> {
  const moved = await tx.get<{ product: string; branch: string }>(
    `SELECT p.name AS product, br.name AS branch FROM stock_movements m
       JOIN product_batches o ON o.movement_id = m.id
       JOIN product_batches b ON b.product_id = m.product_id AND b.remaining > 0 AND b.branch_id <> ? AND b.origin_id = o.id
       JOIN products p ON p.id = b.product_id JOIN branches br ON br.id = b.branch_id
      WHERE m.reference_type = 'purchase' AND m.reference_id = ? LIMIT 1`, [branchId, id]);
  if (moved) throw new AppError(`${moved.product}: bu alıştaki malın bir kısmı ${moved.branch} şubesinde. Önce geri aktarın, sonra alışı iptal edin.`, 'moved_stock');
}

/** Alışı ters hareketle iptal eder. Malın bir kısmı satıldıysa ve stok yetmiyorsa reddedilir. */
export function cancelPurchase(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    const purchase = await tx.get<{ status: string; branch_id: number }>('SELECT status, branch_id FROM purchases WHERE id = ?', [id]);
    if (!purchase) throw new AppError('Alış bulunamadı.', 'not_found');
    if (purchase.status !== 'completed') throw new AppError('Bu alış zaten iptal edilmiş.');
    const items = await tx.all<PurchaseItem>(
      'SELECT * FROM purchase_items WHERE purchase_id = ?', [id]);
    await assertNotMoved(tx, id, purchase.branch_id);
    for (const item of items) {
      if ((await getBranchStock(tx, item.product_id, purchase.branch_id)) < item.quantity) {
        throw new AppError(`${item.product_name}: alınan miktarın bir kısmı stoktan çıkmış, alış iptal edilemez.`, 'insufficient_stock');
      }
      await applyMovement(tx, {
        productId: item.product_id, branchId: purchase.branch_id, type: 'return_out', quantity: -item.quantity, unitCostX100: unitCostX100(item.quantity, item.unit_price, item.total_price),
        referenceType: 'purchase_cancel', referenceId: id, preferPurchaseId: id, description: `Alış #${id} iptali`,
      });
    }
    const now = Date.now();
    await tx.run("UPDATE purchases SET status = 'cancelled', cancelled_at = ?, cancelled_day = ? WHERE id = ?", [now, toDay(now), id]);
    // Alış fiyatı, geçerli kalan son ücretli alışa ya da ondan sonra elle girilen fiyata döner.
    for (const productId of new Set(items.map((i) => i.product_id))) {
      const last = await tx.get<{ price: number; at: number }>(
        `SELECT i.unit_price AS price, p.created_at AS at FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
          WHERE i.product_id = ? AND i.unit_price > 0 AND p.status = 'completed' ORDER BY p.purchase_day DESC, i.id DESC LIMIT 1`, [productId]);
      const manual = await tx.get<{ price: number; at: number }>(
        `SELECT new_price AS price, created_at AS at FROM price_history
          WHERE product_id = ? AND kind = 'purchase' AND source IN (${MANUAL_PRICE_SOURCES.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, [productId, ...MANUAL_PRICE_SOURCES]);
      const product = (await tx.get<{ purchase_price: number; stock_quantity: number }>('SELECT purchase_price, stock_quantity FROM products WHERE id = ?', [productId]))!;
      const price = (last && manual ? (manual.at > last.at ? manual : last) : (last ?? manual))?.price ?? product.purchase_price;
      await recordPrice(tx, productId, 'purchase', product.purchase_price, price, `Alış #${id} iptali`);
      await tx.run('UPDATE products SET purchase_price = ? WHERE id = ?', [price, productId]);
      if (product.stock_quantity <= 0) await tx.run('UPDATE products SET avg_cost_x100 = ? WHERE id = ?', [price * 100, productId]);
    }
  });
}

/** Kalan borca ödeme ekler. */
export async function payPurchase(db: Db, id: number, amount: number): Promise<void> {
  await db.tx(async (tx) => {
    const p = await tx.get<Purchase>('SELECT * FROM purchases WHERE id = ?', [id]);
    if (!p || p.status !== 'completed') throw new AppError('Alış bulunamadı.', 'not_found');
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > p.total_amount - p.paid_amount) throw new AppError('Ödeme kalan borçtan fazla olamaz.');
    await tx.run('UPDATE purchases SET paid_amount = paid_amount + ? WHERE id = ?', [amount, id]);
  });
}

const SELECT = `SELECT p.*, br.name AS branch_name, s.name AS supplier_name,
   (SELECT COUNT(*) FROM purchase_items i WHERE i.purchase_id = p.id) AS item_count,
   (SELECT group_concat(product_name, ', ') FROM (SELECT product_name FROM purchase_items i WHERE i.purchase_id = p.id GROUP BY i.product_id ORDER BY MIN(i.id))) AS item_names
  FROM purchases p JOIN branches br ON br.id = p.branch_id LEFT JOIN suppliers s ON s.id = p.supplier_id`;

export interface PurchaseFilter { range?: DayRange; supplierId?: number; branchId?: number }
function purchaseWhere(filter: PurchaseFilter) {
  const where = ['1 = 1'];
  const params: SqlValue[] = [];
  if (filter.range) {
    where.push('p.purchase_day BETWEEN ? AND ?');
    params.push(filter.range.from, filter.range.to);
  }
  if (filter.supplierId) {
    where.push('p.supplier_id = ?');
    params.push(filter.supplierId);
  }
  if (filter.branchId) {
    where.push('p.branch_id = ?');
    params.push(filter.branchId);
  }
  return { sql: where.join(' AND '), params };
}

export function listPurchases(db: Db, filter: PurchaseFilter & { limit?: number; offset?: number } = {}): Promise<Purchase[]> {
  const { sql, params } = purchaseWhere(filter);
  return db.all<Purchase>(`${SELECT} WHERE ${sql} ORDER BY p.purchase_day DESC, p.id DESC LIMIT ? OFFSET ?`, [
    ...params, filter.limit ?? 100, filter.offset ?? 0,
  ]);
}
/** Filtreye uyan bütün alışların adedi, toplamı ve kalan borcu (iptal edilenler tutara girmez). */
export async function summarizePurchases(db: Db, filter: PurchaseFilter = {}): Promise<{ count: number; total: number; unpaid: number }> {
  const { sql, params } = purchaseWhere(filter);
  return (await db.get<{ count: number; total: number; unpaid: number }>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.total_amount END),0) AS total,
            COALESCE(SUM(CASE WHEN p.status = 'completed' THEN p.total_amount - p.paid_amount END),0) AS unpaid
       FROM purchases p WHERE ${sql}`, params))!;
}
export const getPurchase = (db: Db, id: number) => db.get<Purchase>(`${SELECT} WHERE p.id = ?`, [id]);
export const getPurchaseItems = (db: Db, id: number) =>
  db.all<PurchaseItem>('SELECT i.*, p.unit FROM purchase_items i JOIN products p ON p.id = i.product_id WHERE i.purchase_id = ? ORDER BY i.id', [id]);
