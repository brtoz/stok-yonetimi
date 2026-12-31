import type { Db } from '@/db/types';

/** Şubenin kapatılmasını engelleyen stoklar (arşivdeki ürünler dahil) */
export const getBranchBlockers = async (db: Db, branchId: number) =>
  (await db.get<{ positive: number; negative: number }>(
    'SELECT COALESCE(SUM(quantity > 0), 0) AS positive, COALESCE(SUM(quantity < 0), 0) AS negative FROM product_stock WHERE branch_id = ?', [branchId]))!;

export interface TransferProduct { id: number; name: string; unit: string; stock: number }
/** Şubede stoğu bulunan bütün ürünler; pasife alınmış ürünler de taşınabilir. */
export const listTransferable = (db: Db, branchId: number) =>
  db.all<TransferProduct>(
    `SELECT p.id, p.name, p.unit, s.quantity AS stock FROM product_stock s JOIN products p ON p.id = s.product_id
      WHERE s.branch_id = ? AND s.quantity > 0 ORDER BY p.search_name`, [branchId]);
