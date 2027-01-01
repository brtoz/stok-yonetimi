import type { Db } from '@/db/types';
import { toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { formatQty } from '@/lib/numbers';
import { blankToNull, searchKey } from '@/lib/text';

import { updateSettings } from './settings';
import { applyMovement } from './stock';

export type BranchKind = 'branch' | 'warehouse';
export const BRANCH_KIND_LABELS: Record<BranchKind, string> = { branch: 'Şube', warehouse: 'Depo' };
export interface Branch {
  id: number;
  name: string;
  kind: BranchKind;
  address: string | null;
  is_active: number;
  created_at: number;
  /** Stokta bulunan aktif ürün çeşidi */
  product_count: number;
  /** Stok değerine dahil pasif ürün çeşidi */
  passive_count: number;
  cost_value: number;
}

/** Aktif şubeler; `all` ile pasifler de gelir. Tek şube varsa ekranlar şube seçimini göstermez. */
export const listBranches = (db: Db, all = false): Promise<Branch[]> =>
  db.all<Branch>(
    `SELECT b.*, COALESCE(SUM(s.quantity > 0 AND p.is_active), 0) AS product_count, COALESCE(SUM(s.quantity > 0 AND NOT p.is_active), 0) AS passive_count,
            CAST(ROUND(COALESCE(SUM(MAX(s.quantity, 0) * 1.0 * p.avg_cost_x100 / 100000), 0)) AS INTEGER) AS cost_value
       FROM branches b LEFT JOIN product_stock s ON s.branch_id = b.id LEFT JOIN products p ON p.id = s.product_id
      ${all ? '' : 'WHERE b.is_active = 1'} GROUP BY b.id ORDER BY b.is_active DESC, b.id`);

export async function saveBranch(db: Db, input: { name: string; kind: BranchKind; address?: string }, id?: number): Promise<number> {
  const name = input.name.trim();
  if (!name) throw new AppError('Şube adı boş bırakılamaz.');
  return db.tx(async (tx) => {
    const others = await tx.all<{ id: number; name: string }>('SELECT id, name FROM branches');
    if (others.some((b) => b.id !== id && searchKey(b.name) === searchKey(name))) throw new AppError(`"${name}" zaten kayıtlı.`, 'duplicate');
    if (id) {
      await tx.run('UPDATE branches SET name = ?, kind = ?, address = ? WHERE id = ?', [name, input.kind, blankToNull(input.address), id]);
      return id;
    }
    return (await tx.run('INSERT INTO branches (name, kind, address, created_at) VALUES (?,?,?,?)', [name, input.kind, blankToNull(input.address), Date.now()])).lastId;
  });
}

const requireActive = async (tx: Db, id: number) => {
  const branch = await tx.get<{ name: string; is_active: number }>('SELECT name, is_active FROM branches WHERE id = ?', [id]);
  if (!branch?.is_active) throw new AppError('Şube bulunamadı veya pasif.', 'not_found');
  return branch;
};
export async function setActiveBranch(db: Db, id: number): Promise<void> {
  await db.tx(async (tx) => {
    await requireActive(tx, id);
    await updateSettings(tx, { activeBranchId: id });
  });
}

/** Şube silinmez, pasife alınır. Stoku olan ya da etkin şube kapatılamaz. */
export async function setBranchActive(db: Db, id: number, active: boolean): Promise<void> {
  await db.tx(async (tx) => {
    if (!active) {
      const current = await tx.get<{ value: string }>("SELECT value FROM settings WHERE key = 'activeBranchId'");
      if (Number(current?.value ?? 1) === id) throw new AppError('Etkin şube kapatılamaz. Önce başka bir şubeye geçin.');
      if (await tx.get('SELECT 1 AS x FROM product_stock WHERE branch_id = ? AND quantity <> 0 LIMIT 1', [id])) {
        throw new AppError('Bu şubede stok var. Önce ürünleri başka bir şubeye aktarın.', 'has_stock');
      }
    }
    await tx.run('UPDATE branches SET is_active = ? WHERE id = ?', [active ? 1 : 0, id]);
  });
}

/** Ürünün şubelere göre stoku; pasif şubeler yalnızca stokları varsa görünür. */
export const getStockByBranch = (db: Db, productId: number) =>
  db.all<{ branch_id: number; name: string; quantity: number }>(
    `SELECT b.id AS branch_id, b.name, COALESCE(s.quantity, 0) AS quantity FROM branches b
       LEFT JOIN product_stock s ON s.branch_id = b.id AND s.product_id = ?
      WHERE b.is_active = 1 OR COALESCE(s.quantity, 0) <> 0 ORDER BY b.id`, [productId]);

export interface TransferInput {
  fromBranchId: number;
  toBranchId: number;
  items: { productId: number; quantity: number }[];
  note?: string;
}
/** Malı maliyeti, SKT'si ve parti numarasıyla birlikte taşır. İşletmenin toplam stoku ve ortalama maliyeti değişmez. */
export function transferStock(db: Db, input: TransferInput): Promise<number> {
  return db.tx(async (tx) => {
    if (input.fromBranchId === input.toBranchId) throw new AppError('Çıkış ve varış şubesi farklı olmalıdır.');
    if (!input.items.length) throw new AppError('Aktarılacak ürün ekleyin.');
    if (new Set(input.items.map((i) => i.productId)).size !== input.items.length) throw new AppError('Aynı ürün iki kez eklenemez.');
    const from = await requireActive(tx, input.fromBranchId);
    const to = await requireActive(tx, input.toBranchId);
    const now = Date.now();
    const { lastId: id } = await tx.run('INSERT INTO stock_transfers (from_branch_id, to_branch_id, note, day, created_at) VALUES (?,?,?,?,?)', [
      input.fromBranchId, input.toBranchId, blankToNull(input.note), toDay(now), now,
    ]);
    for (const item of input.items) {
      if (!(item.quantity > 0)) throw new AppError('Miktar sıfırdan büyük olmalıdır.');
      const base = { productId: item.productId, referenceType: 'transfer', referenceId: id, description: `${from.name} → ${to.name}`, now };
      const before = await tx.get<{ avg_cost_x100: number; name: string; unit: string; q: number }>(
        `SELECT p.avg_cost_x100, p.name, p.unit, COALESCE(s.quantity, 0) AS q FROM products p
           LEFT JOIN product_stock s ON s.product_id = p.id AND s.branch_id = ? WHERE p.id = ?`, [input.fromBranchId, item.productId]);
      // Eksi stok ayarı satış içindir; fiziksel olarak bulunmayan mal taşınamaz.
      if (before && before.q < item.quantity) {
        throw new AppError(`${before.name}: ${from.name} şubesinde yetersiz stok (mevcut ${formatQty(before.q, before.unit)}).`, 'insufficient_stock', { productId: item.productId, stock: before.q });
      }
      const out = await applyMovement(tx, { ...base, branchId: input.fromBranchId, type: 'transfer_out', quantity: -item.quantity });
      await applyMovement(tx, { ...base, branchId: input.toBranchId, type: 'transfer_in', quantity: item.quantity, unitCostX100: out.unitCostX100, costTotal: out.costTotal, pieces: out.pieces });
      // Yuvarlama ve ara adımlar ortalamayı kaydırmasın
      await tx.run('UPDATE products SET avg_cost_x100 = ? WHERE id = ?', [before!.avg_cost_x100, item.productId]);
      await tx.run('INSERT INTO stock_transfer_items (transfer_id, product_id, quantity, cost_total) VALUES (?,?,?,?)', [id, item.productId, item.quantity, out.costTotal]);
    }
    return id;
  });
}

export interface Transfer {
  id: number;
  from_branch_id: number;
  to_branch_id: number;
  from_name: string;
  to_name: string;
  note: string | null;
  day: Day;
  created_at: number;
  item_count: number;
  cost_total: number;
}
const TRANSFER = `SELECT t.*, f.name AS from_name, g.name AS to_name,
    (SELECT COUNT(*) FROM stock_transfer_items i WHERE i.transfer_id = t.id) AS item_count,
    (SELECT COALESCE(SUM(cost_total),0) FROM stock_transfer_items i WHERE i.transfer_id = t.id) AS cost_total
  FROM stock_transfers t JOIN branches f ON f.id = t.from_branch_id JOIN branches g ON g.id = t.to_branch_id`;
/** `branchId`: bu şubeden çıkan veya bu şubeye gelen transferler */
export const listTransfers = (db: Db, limit = 100, offset = 0, branchId?: number) =>
  db.all<Transfer>(`${TRANSFER} WHERE ?1 IS NULL OR t.from_branch_id = ?1 OR t.to_branch_id = ?1 ORDER BY t.id DESC LIMIT ?2 OFFSET ?3`, [branchId ?? null, limit, offset]);
export const getTransfer = (db: Db, id: number) => db.get<Transfer>(`${TRANSFER} WHERE t.id = ?`, [id]);
export const getTransferItems = (db: Db, id: number) =>
  db.all<{ id: number; product_id: number; product_name: string; unit: string; quantity: number; cost_total: number }>(
    'SELECT i.*, p.name AS product_name, p.unit FROM stock_transfer_items i JOIN products p ON p.id = i.product_id WHERE i.transfer_id = ? ORDER BY i.id', [id]);
