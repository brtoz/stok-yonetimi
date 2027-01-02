import type { Db } from '@/db/types';
import type { CustomerEntryKind } from '@/services/domain';
import { getProduct, type Product } from '@/services/products';
import { profitSql } from '@/services/reports';

export type OperationKind = 'sale' | 'sale_cancel' | 'return' | 'purchase' | 'purchase_cancel' | 'stock' | 'count' | 'transfer' | CustomerEntryKind | `${CustomerEntryKind}_cancel`;
export interface Operation {
  kind: OperationKind;
  /** Veresiye kayıtlarında müşteri */
  ref_id: number;
  at: number;
  /** Para (satış/alış; veresiyede kasaya giren artı, borca etkisi olan kayıtlarda borç değişimi) ya da işaretli miktar (stok); sayımda ürün sayısı */
  amount: number;
  detail: string | null;
  unit: string | null;
  /** Transferde "çıkış → varış" */
  branch: string;
}
/** İşlemler sekmesindeki karışık akış; en son kaydedilen üstte. */
export const listRecentOperations = (db: Db, limit: number): Promise<Operation[]> =>
  db.all<Operation>(
    `SELECT * FROM (
       SELECT * FROM (SELECT 'sale' AS kind, s.id AS ref_id, s.created_at AS at, s.total_amount AS amount,
         CASE WHEN s.sale_at < s.created_at THEN strftime('%d.%m.%Y', s.sale_day) || ' satışı · ' ELSE '' END || (SELECT group_concat(product_name, ', ') FROM sale_items i WHERE i.sale_id = s.id) AS detail, NULL AS unit, (SELECT name FROM branches b WHERE b.id = s.branch_id) AS branch FROM sales s ORDER BY s.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'sale_cancel', s.id, s.cancelled_at, -s.total_amount, s.transaction_number, NULL, (SELECT name FROM branches b WHERE b.id = s.branch_id)
         FROM sales s WHERE s.status = 'cancelled' ORDER BY s.cancelled_at DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'return', r.sale_id, r.created_at, -r.total_amount,
         (SELECT group_concat(si.product_name, ', ') FROM sale_return_items ri JOIN sale_items si ON si.id = ri.sale_item_id WHERE ri.return_id = r.id), NULL,
         (SELECT name FROM branches b WHERE b.id = r.branch_id)
         FROM sale_returns r ORDER BY r.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'purchase', p.id, p.created_at, p.total_amount,
         COALESCE((SELECT name || ' · ' FROM suppliers x WHERE x.id = p.supplier_id), '') ||
         (SELECT group_concat(product_name, ', ') FROM (SELECT product_name FROM purchase_items i WHERE i.purchase_id = p.id GROUP BY i.product_id ORDER BY MIN(i.id))), NULL,
         (SELECT name FROM branches b WHERE b.id = p.branch_id) FROM purchases p ORDER BY p.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'purchase_cancel', p.id, p.cancelled_at, -p.total_amount, 'Alış #' || p.id, NULL, (SELECT name FROM branches b WHERE b.id = p.branch_id)
         FROM purchases p WHERE p.status = 'cancelled' ORDER BY p.cancelled_at DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'stock', m.product_id, m.created_at, m.quantity, p.name, p.unit, (SELECT name FROM branches b WHERE b.id = m.branch_id)
         FROM stock_movements m JOIN products p ON p.id = m.product_id WHERE m.reference_type IN ('manual','opening') ORDER BY m.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'count', c.id, c.created_at, (SELECT COUNT(*) FROM stock_count_items i WHERE i.count_id = c.id), c.note, NULL,
         (SELECT name FROM branches b WHERE b.id = c.branch_id) FROM stock_counts c ORDER BY c.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT 'transfer', t.id, t.created_at, (SELECT COUNT(*) FROM stock_transfer_items i WHERE i.transfer_id = t.id), t.note, NULL,
         (SELECT name FROM branches b WHERE b.id = t.from_branch_id) || ' → ' || (SELECT name FROM branches b WHERE b.id = t.to_branch_id)
         FROM stock_transfers t ORDER BY t.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT e.kind, e.customer_id, e.created_at, CASE WHEN e.payment_method IS NULL THEN e.amount ELSE -e.amount END,
         CASE WHEN e.day < date(e.created_at / 1000, 'unixepoch', 'localtime') THEN strftime('%d.%m.%Y', e.day) || ' günü için · ' ELSE '' END || (SELECT name FROM customers c WHERE c.id = e.customer_id), NULL,
         (SELECT name FROM branches b WHERE b.id = e.branch_id) FROM customer_entries e ORDER BY e.id DESC LIMIT ?1)
       UNION ALL SELECT * FROM (SELECT e.kind || '_cancel', e.customer_id, e.cancelled_at, CASE WHEN e.payment_method IS NULL THEN -e.amount ELSE e.amount END,
         (SELECT name FROM customers c WHERE c.id = e.customer_id), NULL, (SELECT name FROM branches b WHERE b.id = e.branch_id)
         FROM customer_entries e WHERE e.cancelled_at IS NOT NULL ORDER BY e.cancelled_at DESC LIMIT ?1)
     ) ORDER BY at DESC LIMIT ?1`,
    [limit],
  );

/** Son 30 günde en çok satışta geçen aktif ürünler (boş sepette hızlı ekleme). */
export async function listFrequentProducts(db: Db, limit = 8): Promise<Product[]> {
  const rows = await db.all<{ id: number }>(
    `SELECT i.product_id AS id FROM sale_items i JOIN sales s ON s.id = i.sale_id JOIN products p ON p.id = i.product_id
      WHERE s.status <> 'cancelled' AND p.is_active = 1 AND s.sale_at > ? GROUP BY i.product_id ORDER BY COUNT(*) DESC, i.product_id LIMIT ?`,
    [Date.now() - 30 * 864e5, limit],
  );
  return getProducts(db, rows.map((r) => r.id));
}
export async function getProducts(db: Db, ids: number[], branchId?: number): Promise<Product[]> {
  const rows = await Promise.all(ids.map((id) => getProduct(db, id, branchId)));
  return rows.filter((p) => p !== null);
}

export const lastProductId = async (db: Db) => (await db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM products'))?.id ?? 0;
/** Satış/alış ekranından ürün eklemeye gidip dönünce yeni ürünü bulur. */
export async function findCreatedAfter(db: Db, id: number, branchId?: number): Promise<Product | null> {
  const row = await db.get<{ id: number }>('SELECT id FROM products WHERE id > ? AND is_active = 1 ORDER BY id DESC LIMIT 1', [id]);
  return row && getProduct(db, row.id, branchId);
}

/** Satışın iade ve iptaller düşülmüş geliri, maliyeti ve kârı. */
export const getSaleResult = async (db: Db, saleId: number) =>
  (await db.get<{ revenue: number; cost: number; profit: number }>(
    `SELECT COALESCE(SUM(f.revenue),0) AS revenue, COALESCE(SUM(f.cost),0) AS cost, COALESCE(SUM(${await profitSql(db)}),0) AS profit
       FROM sale_facts f WHERE f.sale_id = ?`, [saleId]))!;

export interface PurchaseLineRow { purchase_id: number; product_name: string; quantity: number; unit: string; unit_price: number }
export const listPurchaseLines = (db: Db, purchaseIds: number[]): Promise<PurchaseLineRow[]> =>
  purchaseIds.length === 0 ? Promise.resolve([]) : db.all(
    `SELECT i.purchase_id, i.product_name, i.quantity, i.unit_price, p.unit FROM purchase_items i JOIN products p ON p.id = i.product_id
      WHERE i.purchase_id IN (${purchaseIds.map(Number).join(',')}) ORDER BY i.id`);
