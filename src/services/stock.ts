import type { Db } from '@/db/types';
import { toDay, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { costTotal, formatQty, QTY } from '@/lib/numbers';
import { blankToNull } from '@/lib/text';

import { isFractional, type MovementType } from './domain';
import { getSettings } from './settings';

export interface StockMovement {
  id: number;
  product_id: number;
  product_name: string;
  unit: string;
  movement_type: MovementType;
  /** İşaretli: giriş +, çıkış − */
  quantity: number;
  unit_cost_x100: number;
  cost_total: number;
  stock_after: number;
  reference_type: string | null;
  reference_id: number | null;
  description: string | null;
  day: string;
  created_at: number;
}

interface MovementInput {
  productId: number;
  type: MovementType;
  quantity: number;
  /** Girişlerde partinin birim maliyeti; verilmezse ürünün güncel maliyeti. */
  unitCostX100?: number;
  referenceType?: string;
  referenceId?: number;
  description?: string | null;
  /** Çıkışta önce bu alışın partileri tüketilir (alış iptali). */
  preferPurchaseId?: number;
  now?: number;
}

interface StockRow {
  name: string;
  unit: string;
  stock_quantity: number;
  avg_cost_x100: number;
  purchase_price: number;
}

export function assertQuantity(quantity: number, unit: string, name: string): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new AppError(`${name}: miktar sıfırdan büyük olmalıdır.`);
  if (!isFractional(unit) && quantity % QTY !== 0) throw new AppError(`${name}: ${unit} birimi için tam sayı girin.`);
}

/** Parti tüketim sırası: geri gelen mal, kalanlardan önce alınmış olduğu için sıranın başına döner. */
export const BATCH_ORDER = "(m.movement_type IN ('sale_cancel','return_in')) DESC, b.id";

/**
 * Stoku değiştiren TEK yer. Hareket kaydı, ürünün stok miktarı, ortalama
 * maliyeti ve FIFO partileri birlikte güncellenir; mutlaka `db.tx` içinde çağrılmalıdır.
 */
export async function applyMovement(tx: Db, input: MovementInput) {
  const { productId, quantity } = input;
  const now = input.now ?? Date.now();
  const product = await tx.get<StockRow>(
    'SELECT name, unit, stock_quantity, avg_cost_x100, purchase_price FROM products WHERE id = ?',
    [productId],
  );
  if (!product) throw new AppError('Ürün bulunamadı.', 'not_found');
  assertQuantity(Math.abs(quantity), product.unit, product.name);

  const stock = product.stock_quantity;
  const newStock = stock + quantity;
  const fallbackCost = product.avg_cost_x100 || product.purchase_price * 100;
  const settings = await getSettings(tx);
  let average = product.avg_cost_x100;
  let unitCost: number;
  let total: number;

  if (quantity > 0) {
    unitCost = input.unitCostX100 ?? fallbackCost;
    total = costTotal(quantity, unitCost);
    average = stock <= 0 ? unitCost : Math.round((stock * average + quantity * unitCost) / newStock);
  } else {
    const out = -quantity;
    if (newStock < 0 && !settings.allowNegativeStock) {
      throw new AppError(
        `${product.name}: yetersiz stok (mevcut ${formatQty(stock, product.unit)}, istenen ${formatQty(out, product.unit)}).`,
        'insufficient_stock',
        { productId, stock, requested: out },
      );
    }
    const batches = await tx.all<{ id: number; remaining: number; unit_cost_x100: number }>(
      `SELECT b.id, b.remaining, b.unit_cost_x100 FROM product_batches b
         LEFT JOIN stock_movements m ON m.id = b.movement_id
        WHERE b.product_id = ? AND b.remaining > 0
        ORDER BY (m.reference_type = 'purchase' AND m.reference_id = ?) DESC, ${BATCH_ORDER}`,
      [productId, input.preferPurchaseId ?? -1],
    );
    let left = out;
    let weighted = 0;
    for (const batch of batches) {
      if (left === 0) break;
      const take = Math.min(left, batch.remaining);
      await tx.run('UPDATE product_batches SET remaining = remaining - ? WHERE id = ?', [take, batch.id]);
      weighted += take * batch.unit_cost_x100;
      left -= take;
    }
    weighted += left * fallbackCost;

    if (input.unitCostX100 !== undefined) {
      // Alış iptali: ortalamadan o alışın kendi maliyeti çıkarılır.
      unitCost = input.unitCostX100;
      const remainingValue = stock * average - out * unitCost;
      if (newStock > 0 && remainingValue > 0) average = Math.round(remainingValue / newStock);
      total = costTotal(out, unitCost);
    } else if (settings.costMethod === 'fifo') {
      unitCost = Math.round(weighted / out);
      total = Math.round(weighted / (QTY * 100));
    } else {
      unitCost = fallbackCost;
      total = costTotal(out, unitCost);
    }
  }

  const { lastId: movementId } = await tx.run(
    `INSERT INTO stock_movements (product_id, movement_type, quantity, unit_cost_x100, cost_total, stock_after,
       reference_type, reference_id, description, day, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [productId, input.type, quantity, unitCost, total, newStock, input.referenceType ?? null, input.referenceId ?? null,
      blankToNull(input.description), toDay(now), now],
  );
  await tx.run('UPDATE products SET stock_quantity = ?, avg_cost_x100 = ? WHERE id = ?', [newStock, average, productId]);
  if (quantity > 0) {
    // Eksi stok varsa gelen malın o kadarı zaten satılmıştır; partide yalnızca kalan tutulur.
    const remaining = Math.max(0, Math.min(quantity, newStock));
    await tx.run(
      'INSERT INTO product_batches (product_id, movement_id, quantity, remaining, unit_cost_x100, created_at) VALUES (?,?,?,?,?,?)',
      [productId, movementId, quantity, remaining, unitCost, now],
    );
  }
  if (settings.costMethod === 'fifo' && newStock > 0) {
    // FIFO'da çıkış en eski partiden olur; stok değeri kalan partilerin kendi maliyetidir.
    await tx.run(
      `UPDATE products SET avg_cost_x100 = (SELECT CAST(ROUND(SUM(1.0 * remaining * unit_cost_x100) / SUM(remaining)) AS INTEGER)
         FROM product_batches WHERE product_id = products.id AND remaining > 0) WHERE id = ?`, [productId]);
  }
  return { movementId, unitCostX100: unitCost, costTotal: total, stockAfter: newStock };
}

export type AdjustType = 'manual_in' | 'manual_out' | 'waste' | 'transfer_in' | 'transfer_out';

/** Manuel giriş/çıkış, fire ve transfer. `quantity` her zaman pozitiftir. */
export async function adjustStock(
  db: Db,
  input: { productId: number; type: AdjustType; quantity: number; unitCost?: number; description?: string },
): Promise<void> {
  if (!(input.quantity > 0)) throw new AppError('Miktar sıfırdan büyük olmalıdır.');
  const incoming = input.type === 'manual_in' || input.type === 'transfer_in';
  await db.tx((tx) =>
    applyMovement(tx, {
      productId: input.productId,
      type: input.type,
      quantity: incoming ? input.quantity : -input.quantity,
      unitCostX100: incoming && input.unitCost !== undefined ? input.unitCost * 100 : undefined,
      referenceType: 'manual',
      description: input.description,
    }),
  );
}

export interface MovementFilter {
  productId?: number;
  types?: MovementType[];
  range?: DayRange;
  limit?: number;
  offset?: number;
}
export function listMovements(db: Db, filter: MovementFilter = {}): Promise<StockMovement[]> {
  const where: string[] = ['1 = 1'];
  const params: (string | number)[] = [];
  if (filter.productId) {
    where.push('m.product_id = ?');
    params.push(filter.productId);
  }
  if (filter.types?.length) {
    where.push(`m.movement_type IN (${filter.types.map(() => '?').join(',')})`);
    params.push(...filter.types);
  }
  if (filter.range) {
    where.push('m.day BETWEEN ? AND ?');
    params.push(filter.range.from, filter.range.to);
  }
  params.push(filter.limit ?? 100, filter.offset ?? 0);
  return db.all<StockMovement>(
    `SELECT m.*, p.name AS product_name, p.unit FROM stock_movements m JOIN products p ON p.id = m.product_id
      WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
    params,
  );
}

export interface CountLine {
  productId: number;
  /** Kullanıcının ekranda gördüğü sistem stoku; bu arada değiştiyse sayım reddedilir. */
  systemQuantity: number;
  countedQuantity: number;
}
/** Onaylanan sayım: her satır saklanır, farklar tek işlemde düzeltme hareketine dönüşür. */
export async function saveStockCount(db: Db, input: { lines: CountLine[]; note?: string }): Promise<number> {
  if (!input.lines.length) throw new AppError('Sayıma en az bir ürün ekleyin.');
  if (new Set(input.lines.map((l) => l.productId)).size !== input.lines.length) {
    throw new AppError('Aynı ürün sayımda iki kez yer alamaz.');
  }
  return db.tx(async (tx) => {
    const now = Date.now();
    const { lastId: countId } = await tx.run('INSERT INTO stock_counts (note, day, created_at) VALUES (?,?,?)', [
      blankToNull(input.note), toDay(now), now,
    ]);
    for (const line of input.lines) {
      const product = await tx.get<{ name: string; unit: string; stock_quantity: number }>(
        'SELECT name, unit, stock_quantity FROM products WHERE id = ?',
        [line.productId],
      );
      if (!product) throw new AppError('Ürün bulunamadı.', 'not_found');
      if (line.countedQuantity !== 0) assertQuantity(line.countedQuantity, product.unit, product.name);
      if (product.stock_quantity !== line.systemQuantity) {
        throw new AppError(
          `${product.name}: sayım sırasında stok değişti (${formatQty(line.systemQuantity)} → ${formatQty(product.stock_quantity)}). Ürünü yeniden sayın.`,
          'stale_count',
          { productId: line.productId, stock: product.stock_quantity },
        );
      }
      const difference = line.countedQuantity - line.systemQuantity;
      let movementId: number | null = null;
      if (difference !== 0) {
        ({ movementId } = await applyMovement(tx, {
          productId: line.productId,
          type: difference > 0 ? 'count_surplus' : 'count_shortage',
          quantity: difference,
          referenceType: 'count',
          referenceId: countId,
          description: `Sayım: ${formatQty(line.systemQuantity)} → ${formatQty(line.countedQuantity)}`,
          now,
        }));
      }
      await tx.run(
        'INSERT INTO stock_count_items (count_id, product_id, system_quantity, counted_quantity, movement_id) VALUES (?,?,?,?,?)',
        [countId, line.productId, line.systemQuantity, line.countedQuantity, movementId],
      );
    }
    return countId;
  });
}

export interface StockCountSummary {
  id: number;
  note: string | null;
  day: string;
  created_at: number;
  item_count: number;
  difference_count: number;
}
export const listStockCounts = (db: Db): Promise<StockCountSummary[]> =>
  db.all(
    `SELECT c.*, COUNT(i.id) AS item_count, COALESCE(SUM(i.counted_quantity <> i.system_quantity), 0) AS difference_count
       FROM stock_counts c LEFT JOIN stock_count_items i ON i.count_id = c.id GROUP BY c.id ORDER BY c.id DESC`,
  );
export const getStockCountItems = (db: Db, countId: number) =>
  db.all<{ id: number; product_id: number; product_name: string; unit: string; system_quantity: number; counted_quantity: number }>(
    `SELECT i.*, p.name AS product_name, p.unit FROM stock_count_items i JOIN products p ON p.id = i.product_id
      WHERE i.count_id = ? ORDER BY p.search_name`,
    [countId],
  );

/** Hareket toplamı, stok miktarı ve parti kalanlarının tutarlılığını denetler; sorunlu ürünleri döner. */
export const verifyStockIntegrity = (db: Db) =>
  db.all<{ id: number; name: string; stock_quantity: number; movement_total: number; batch_total: number }>(
    `SELECT * FROM (
       SELECT p.id, p.name, p.stock_quantity,
              COALESCE((SELECT SUM(quantity) FROM stock_movements WHERE product_id = p.id), 0) AS movement_total,
              COALESCE((SELECT SUM(remaining) FROM product_batches WHERE product_id = p.id), 0) AS batch_total
         FROM products p)
      WHERE stock_quantity <> movement_total OR batch_total <> MAX(stock_quantity, 0)`,
  );
