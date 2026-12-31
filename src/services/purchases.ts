import type { Db, SqlValue } from '@/db/types';
import { isDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { lineTotal } from '@/lib/numbers';
import { blankToNull } from '@/lib/text';

import type { PaymentMethod } from './domain';
import { recordPrice } from './products';
import { applyMovement } from './stock';

export type PaymentState = 'paid' | 'partial' | 'unpaid';
export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = { paid: 'Ödendi', partial: 'Kısmi ödendi', unpaid: 'Ödenmedi' };

export interface Purchase {
  id: number;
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
}
export const paymentState = (p: Pick<Purchase, 'total_amount' | 'paid_amount'>): PaymentState =>
  p.paid_amount >= p.total_amount ? 'paid' : p.paid_amount > 0 ? 'partial' : 'unpaid';

export interface PurchaseInput {
  items: { productId: number; quantity: number; unitPrice: number }[];
  supplierId?: number | null;
  invoiceNumber?: string;
  paymentMethod: PaymentMethod;
  /** Verilmezse tamamı ödenmiş sayılır. */
  paidAmount?: number;
  day?: Day;
  description?: string;
}

export function createPurchase(db: Db, input: PurchaseInput): Promise<number> {
  return db.tx(async (tx) => {
    if (!input.items.length) throw new AppError('Alışa en az bir ürün ekleyin.');
    if (input.items.some((i) => !Number.isSafeInteger(i.unitPrice) || i.unitPrice < 0)) throw new AppError('Birim alış fiyatı geçersiz.');
    const day = input.day ?? toDay();
    if (!isDay(day) || day > toDay()) throw new AppError('Alış tarihi bugünden ileri olamaz.');
    const total = input.items.reduce((sum, i) => sum + lineTotal(i.quantity, i.unitPrice), 0);
    const paid = input.paidAmount ?? total;
    if (!Number.isSafeInteger(paid) || paid < 0 || paid > total) throw new AppError('Ödenen tutar 0 ile toplam tutar arasında olmalıdır.');
    const invoice = blankToNull(input.invoiceNumber);
    if (invoice && input.supplierId) {
      const same = await tx.get(
        "SELECT id FROM purchases WHERE supplier_id = ? AND invoice_number = ? AND status = 'completed'", [input.supplierId, invoice]);
      if (same) throw new AppError('Bu tedarikçinin aynı numaralı faturası zaten kayıtlı.', 'duplicate');
    }

    const { lastId: id } = await tx.run(
      `INSERT INTO purchases (supplier_id, invoice_number, total_amount, paid_amount, payment_method, description, purchase_day, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [input.supplierId ?? null, invoice, total, paid, input.paymentMethod, blankToNull(input.description), day, Date.now()],
    );
    for (const item of input.items) {
      await applyMovement(tx, {
        productId: item.productId, type: 'purchase', quantity: item.quantity, unitCostX100: item.unitPrice * 100,
        referenceType: 'purchase', referenceId: id,
      });
      const product = (await tx.get<{ name: string; purchase_price: number }>('SELECT name, purchase_price FROM products WHERE id = ?', [item.productId]))!;
      await tx.run('INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit_price, total_price) VALUES (?,?,?,?,?,?)', [
        id, item.productId, product.name, item.quantity, item.unitPrice, lineTotal(item.quantity, item.unitPrice),
      ]);
      await recordPrice(tx, item.productId, 'purchase', product.purchase_price, item.unitPrice, `Alış #${id}`);
      await tx.run('UPDATE products SET purchase_price = ?, updated_at = ? WHERE id = ?', [item.unitPrice, Date.now(), item.productId]);
    }
    return id;
  });
}

/** Alışı ters hareketle iptal eder. Malın bir kısmı satıldıysa ve stok yetmiyorsa reddedilir. */
export function cancelPurchase(db: Db, id: number): Promise<void> {
  return db.tx(async (tx) => {
    const purchase = await tx.get<{ status: string }>('SELECT status FROM purchases WHERE id = ?', [id]);
    if (!purchase) throw new AppError('Alış bulunamadı.', 'not_found');
    if (purchase.status !== 'completed') throw new AppError('Bu alış zaten iptal edilmiş.');
    const items = await tx.all<PurchaseItem>(
      'SELECT * FROM purchase_items WHERE purchase_id = ?', [id]);
    for (const item of items) {
      const current = (await tx.get<{ stock_quantity: number }>('SELECT stock_quantity FROM products WHERE id = ?', [item.product_id]))!;
      if (current.stock_quantity < item.quantity) {
        throw new AppError(`${item.product_name}: alınan miktarın bir kısmı stoktan çıkmış, alış iptal edilemez.`, 'insufficient_stock');
      }
      await applyMovement(tx, {
        productId: item.product_id, type: 'return_out', quantity: -item.quantity, unitCostX100: item.unit_price * 100,
        referenceType: 'purchase_cancel', referenceId: id, preferPurchaseId: id, description: `Alış #${id} iptali`,
      });
    }
    const now = Date.now();
    await tx.run("UPDATE purchases SET status = 'cancelled', cancelled_at = ?, cancelled_day = ? WHERE id = ?", [now, toDay(now), id]);
    // Son alış fiyatı, geçerli kalan en son alışa döner.
    for (const productId of new Set(items.map((i) => i.product_id))) {
      const last = await tx.get<{ unit_price: number }>(
        `SELECT i.unit_price FROM purchase_items i JOIN purchases p ON p.id = i.purchase_id
          WHERE i.product_id = ? AND p.status = 'completed' ORDER BY i.id DESC LIMIT 1`, [productId]);
      if (!last) continue;
      const product = (await tx.get<{ purchase_price: number }>('SELECT purchase_price FROM products WHERE id = ?', [productId]))!;
      await recordPrice(tx, productId, 'purchase', product.purchase_price, last.unit_price, `Alış #${id} iptali`);
      await tx.run('UPDATE products SET purchase_price = ? WHERE id = ?', [last.unit_price, productId]);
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

const SELECT = `SELECT p.*, s.name AS supplier_name,
   (SELECT COUNT(*) FROM purchase_items i WHERE i.purchase_id = p.id) AS item_count,
   (SELECT group_concat(product_name, ', ') FROM purchase_items i WHERE i.purchase_id = p.id) AS item_names
  FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id`;

export function listPurchases(
  db: Db, filter: { range?: DayRange; supplierId?: number; limit?: number; offset?: number } = {},
): Promise<Purchase[]> {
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
  return db.all<Purchase>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY p.purchase_day DESC, p.id DESC LIMIT ? OFFSET ?`, [
    ...params, filter.limit ?? 100, filter.offset ?? 0,
  ]);
}
export const getPurchase = (db: Db, id: number) => db.get<Purchase>(`${SELECT} WHERE p.id = ?`, [id]);
export const getPurchaseItems = (db: Db, id: number) =>
  db.all<PurchaseItem>('SELECT i.*, p.unit FROM purchase_items i JOIN products p ON p.id = i.product_id WHERE i.purchase_id = ? ORDER BY i.id', [id]);
