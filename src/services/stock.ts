import type { Db } from '@/db/types';
import { isDay, toDay, type Day, type DayRange } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { costTotal, formatQty, QTY } from '@/lib/numbers';
import { blankToNull } from '@/lib/text';

import { isFractional, type MovementType } from './domain';
import { getSettings, type Settings } from './settings';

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
  /** Bütün şubelerin toplamı */
  stock_after: number;
  branch_id: number;
  branch_name: string;
  branch_stock_after: number;
  reference_type: string | null;
  reference_id: number | null;
  description: string | null;
  day: string;
  created_at: number;
}

/** Bir partinin hareketteki payı */
export interface BatchPiece {
  quantity: number;
  unitCostX100: number;
  batchNumber: string | null;
  expiryDate: Day | null;
  /** FIFO sırasının korunduğu ilk parti */
  originId: number | null;
}

interface MovementInput {
  productId: number;
  type: MovementType;
  quantity: number;
  /** Verilmezse etkin şube */
  branchId?: number;
  /** Girişlerde partinin birim maliyeti; verilmezse ürünün güncel maliyeti. */
  unitCostX100?: number;
  /** Girişin toplam değeri; asıl çıkışın tutarı birim maliyet yuvarlamasıyla değişmesin (transfer, iptal, iade). */
  costTotal?: number;
  /** Girişte açılacak partiler (transfer, iade, SKT'li alış). Miktarları toplamı `quantity` olmalıdır. */
  pieces?: BatchPiece[];
  /** Çıkışta yalnızca bu parti tüketilir (SKT'si geçmiş partiyi fireye ayırma). */
  batchId?: number;
  referenceType?: string;
  referenceId?: number;
  description?: string | null;
  /** Çıkışta önce bu alıştan gelen partiler tüketilir; transfer ya da iadeyle dönmüş olanlar dahil (alış iptali). */
  preferPurchaseId?: number;
  now?: number;
  /** Toplu kayıtta ayar ve şube her satırda yeniden okunmasın; aynı transaction içinde `movementContext` ile alınır. */
  context?: MovementContext;
}
export interface MovementContext { settings: Settings; branch: { id: number; name: string } }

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
export function assertExpiry(expiry: Day | null | undefined): void {
  if (expiry && !isDay(expiry)) throw new AppError('Son kullanma tarihi geçersiz.');
}

/**
 * Parti tüketim sırası: önce son kullanma tarihi yakın olan (FEFO), tarihsizlerde ilk giren.
 * İade gelen mal, kalanlardan önce alınmış olduğu için sıranın başına döner.
 */
export const BATCH_ORDER =
  "b.expiry_date IS NULL, b.expiry_date, (m.movement_type IN ('sale_cancel','return_in')) DESC, COALESCE(b.origin_id, b.id), b.id";

export async function getBranchStock(db: Db, productId: number, branchId: number): Promise<number> {
  const row = await db.get<{ quantity: number }>('SELECT quantity FROM product_stock WHERE product_id = ? AND branch_id = ?', [productId, branchId]);
  return row?.quantity ?? 0;
}

type CostRow = Pick<StockRow, 'stock_quantity' | 'avg_cost_x100' | 'purchase_price'>;
/** Stok varken maliyet ortalamadır, bedelsiz malda 0 da olabilir. Alış fiyatı yalnızca dayanacak stok yokken kullanılır. */
export const stockCost = (p: CostRow): number => (p.stock_quantity > 0 ? p.avg_cost_x100 : p.avg_cost_x100 || p.purchase_price * 100);
/** Partisi bilinmeyen çıkışın değeri. `available` kadarı eldeki stoktan, kalanı (eksiye düşen pay) tahmini maliyetle. */
function estimatedCost(p: CostRow, quantity: number, available: number): number {
  const covered = Math.min(quantity, Math.max(0, available));
  return covered * stockCost(p) + (quantity - covered) * (p.avg_cost_x100 || p.purchase_price * 100);
}
const batchCosts = async (tx: Db, productId: number): Promise<{ cost: number | null; low: number | null; high: number | null }> =>
  (await tx.get<{ cost: number | null; low: number | null; high: number | null }>(
    `SELECT CAST(ROUND(SUM(1.0 * remaining * unit_cost_x100) / SUM(remaining)) AS INTEGER) AS cost, MIN(unit_cost_x100) AS low, MAX(unit_cost_x100) AS high
       FROM product_batches WHERE product_id = ? AND remaining > 0`, [productId]))!;

/** Hareketin yazılacağı açık şube; verilmezse etkin şube. */
export async function movementContext(tx: Db, branchId?: number): Promise<MovementContext> {
  const settings = await getSettings(tx);
  const branch = await tx.get<{ id: number; name: string; is_active: number }>('SELECT id, name, is_active FROM branches WHERE id = ?', [branchId ?? settings.activeBranchId]);
  if (!branch) throw new AppError('Şube bulunamadı.', 'not_found');
  // Kapalı şubeye giren mal satılamaz ve taşınamaz hâlde kalırdı.
  if (!branch.is_active) throw new AppError(`${branch.name} şubesi kapalı, stok hareketi yazılamaz. Önce şubeyi açın.`, 'closed_branch');
  return { settings, branch };
}

/**
 * Stoku değiştiren TEK yer. Hareket kaydı, toplam ve şube stoku, ortalama maliyet
 * ve partiler birlikte güncellenir; mutlaka `db.tx` içinde çağrılmalıdır.
 * Maliyet işletme genelinde tektir; miktar ve partiler şubeye aittir.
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

  const { settings, branch } = input.context ?? (await movementContext(tx, input.branchId));
  const branchId = branch.id;

  const stock = product.stock_quantity;
  const newStock = stock + quantity;
  const branchStock = await getBranchStock(tx, productId, branchId);
  const newBranchStock = branchStock + quantity;
  const fallbackCost = stockCost(product);
  let average = product.avg_cost_x100;
  let unitCost: number;
  let total: number;
  /** Çıkışta tüketilen, girişte açılan parti payları */
  let pieces: BatchPiece[] = [];
  const consumed: { batchId: number; quantity: number }[] = [];

  if (quantity > 0) {
    unitCost = input.unitCostX100 ?? fallbackCost;
    total = input.costTotal ?? costTotal(quantity, unitCost);
    pieces = input.pieces ?? [{ quantity, unitCostX100: unitCost, batchNumber: null, expiryDate: null, originId: null }];
    if (pieces.reduce((sum, p) => sum + p.quantity, 0) !== quantity || pieces.some((p) => p.quantity <= 0)) {
      throw new AppError(`${product.name}: parti miktarlarının toplamı girilen miktara eşit olmalıdır.`);
    }
    pieces.forEach((p) => assertExpiry(p.expiryDate));
    average = stock <= 0 ? unitCost : Math.round((stock * average + quantity * unitCost) / newStock);
  } else {
    const out = -quantity;
    if (newBranchStock < 0 && !settings.allowNegativeStock) {
      const where = (await tx.get<{ n: number }>('SELECT COUNT(*) AS n FROM branches WHERE is_active = 1'))!.n > 1 ? `${branch.name} şubesinde ` : '';
      throw new AppError(
        `${product.name}: ${where}yetersiz stok (mevcut ${formatQty(branchStock, product.unit)}, istenen ${formatQty(out, product.unit)}).`,
        'insufficient_stock',
        { productId, stock: branchStock, requested: out },
      );
    }
    const batches = await tx.all<{ id: number; remaining: number; unit_cost_x100: number; batch_number: string | null; expiry_date: Day | null; origin_id: number | null }>(
      `SELECT b.* FROM product_batches b
         LEFT JOIN stock_movements m ON m.id = b.movement_id
         LEFT JOIN product_batches o ON o.id = b.origin_id
         LEFT JOIN stock_movements om ON om.id = COALESCE(o.movement_id, b.movement_id)
        WHERE b.product_id = ? AND b.branch_id = ? AND b.remaining > 0 AND (? IS NULL OR b.id = ?)
        ORDER BY (om.reference_type = 'purchase' AND om.reference_id = ?) DESC, ${BATCH_ORDER}`,
      [productId, branchId, input.batchId ?? null, input.batchId ?? null, input.preferPurchaseId ?? -1],
    );
    let left = out;
    let weighted = 0;
    for (const batch of batches) {
      if (left === 0) break;
      const take = Math.min(left, batch.remaining);
      await tx.run('UPDATE product_batches SET remaining = remaining - ? WHERE id = ?', [take, batch.id]);
      consumed.push({ batchId: batch.id, quantity: take });
      pieces.push({ quantity: take, unitCostX100: batch.unit_cost_x100, batchNumber: batch.batch_number, expiryDate: batch.expiry_date, originId: batch.origin_id ?? batch.id });
      weighted += take * batch.unit_cost_x100;
      left -= take;
    }
    if (left > 0) {
      if (input.batchId !== undefined) throw new AppError(`${product.name}: bu partide yeterli miktar yok.`, 'insufficient_stock');
      const value = estimatedCost(product, left, stock - (out - left));
      pieces.push({ quantity: left, unitCostX100: Math.round(value / left), batchNumber: null, expiryDate: null, originId: null });
      weighted += value;
    }

    if (input.unitCostX100 !== undefined) {
      // Alış iptali: ortalamadan o alışın kendi maliyeti çıkarılır.
      unitCost = input.unitCostX100;
      if (newStock > 0) {
        const rest = Math.round((stock * average - out * unitCost) / newStock);
        // Arada satış olduysa kalan değer birkaç adede yığılabilir ya da hiç kalmaz (ör. bedelsiz alışın iptali).
        // Eldeki hiçbir partinin maliyetinde olmayan sonuç yerine partilerin kendi maliyeti geçerlidir.
        const { cost, low, high } = await batchCosts(tx, productId);
        average = cost !== null && (rest < low! || rest > high!) ? cost : Math.max(0, rest);
      }
      total = costTotal(out, unitCost);
    } else if (settings.costMethod === 'fifo') {
      unitCost = Math.round(weighted / out);
      total = Math.round(weighted / (QTY * 100));
    } else {
      const value = estimatedCost(product, out, stock);
      unitCost = Math.round(value / out);
      total = Math.round(value / (QTY * 100));
    }
  }

  const { lastId: movementId } = await tx.run(
    `INSERT INTO stock_movements (product_id, branch_id, movement_type, quantity, unit_cost_x100, cost_total, stock_after, branch_stock_after,
       reference_type, reference_id, description, day, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [productId, branchId, input.type, quantity, unitCost, total, newStock, newBranchStock, input.referenceType ?? null, input.referenceId ?? null,
      blankToNull(input.description), toDay(now), now],
  );
  await tx.run('UPDATE products SET stock_quantity = ?, avg_cost_x100 = ? WHERE id = ?', [newStock, average, productId]);
  await tx.run(
    'INSERT INTO product_stock (product_id, branch_id, quantity) VALUES (?,?,?) ON CONFLICT(product_id, branch_id) DO UPDATE SET quantity = excluded.quantity',
    [productId, branchId, newBranchStock],
  );
  for (const c of consumed) {
    await tx.run('INSERT INTO movement_batches (movement_id, batch_id, quantity) VALUES (?,?,?)', [movementId, c.batchId, c.quantity]);
  }
  if (quantity > 0) {
    // Şubede eksi stok varsa gelen malın o kadarı zaten satılmıştır; partide yalnızca kalan tutulur.
    let absorbed = Math.min(quantity, Math.max(0, -branchStock));
    const used = new Map<BatchPiece, number>();
    // Önce partisiz çıkmış pay düşülür: iptal edilen satışta SKT'li mal gerçekten rafa dönmüştür.
    for (const p of [...pieces.filter((x) => x.originId === null), ...pieces.filter((x) => x.originId !== null)]) {
      used.set(p, Math.min(absorbed, p.quantity));
      absorbed -= used.get(p)!;
    }
    for (const p of pieces) {
      await tx.run(
        `INSERT INTO product_batches (product_id, branch_id, movement_id, quantity, remaining, unit_cost_x100, batch_number, expiry_date, origin_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [productId, branchId, movementId, p.quantity, p.quantity - used.get(p)!, p.unitCostX100, blankToNull(p.batchNumber), p.expiryDate, p.originId, now],
      );
    }
  }
  if (settings.costMethod === 'fifo' && newStock > 0) {
    // FIFO'da çıkış en eski partiden olur; stok değeri kalan partilerin kendi maliyetidir.
    await tx.run('UPDATE products SET avg_cost_x100 = ? WHERE id = ?', [(await batchCosts(tx, productId)).cost ?? average, productId]);
  }
  return { movementId, unitCostX100: unitCost, costTotal: total, stockAfter: newStock, pieces };
}

/** Satışta çıkan partilerin SKT/lot bilgisi; `skip` kadarı önceki iadelerde geri gelmiştir. */
export async function soldPieces(tx: Db, saleId: number, productId: number, skip: number, quantity: number, unitCostX100: number): Promise<BatchPiece[]> {
  const rows = await tx.all<{ quantity: number; batch_number: string | null; expiry_date: Day | null; origin: number }>(
    `SELECT mb.quantity, b.batch_number, b.expiry_date, COALESCE(b.origin_id, b.id) AS origin
       FROM stock_movements m JOIN movement_batches mb ON mb.movement_id = m.id JOIN product_batches b ON b.id = mb.batch_id
      WHERE m.reference_type = 'sale' AND m.reference_id = ? AND m.product_id = ?
      ORDER BY m.id, b.expiry_date IS NULL, b.expiry_date, origin, b.id`, [saleId, productId]);
  const pieces: BatchPiece[] = [];
  let left = quantity;
  for (const row of rows) {
    const skipped = Math.min(skip, row.quantity);
    skip -= skipped;
    const take = Math.min(left, row.quantity - skipped);
    if (take <= 0) continue;
    pieces.push({ quantity: take, unitCostX100, batchNumber: row.batch_number, expiryDate: row.expiry_date, originId: row.origin });
    left -= take;
  }
  if (left > 0) pieces.push({ quantity: left, unitCostX100, batchNumber: null, expiryDate: null, originId: null });
  return pieces;
}

export const singlePiece = (quantity: number, unitCostX100: number, info: { expiryDate?: Day | null; batchNumber?: string | null } = {}): BatchPiece => ({
  quantity, unitCostX100, expiryDate: info.expiryDate || null, batchNumber: blankToNull(info.batchNumber), originId: null,
});
async function currentCost(tx: Db, productId: number): Promise<number> {
  const p = await tx.get<CostRow>('SELECT stock_quantity, avg_cost_x100, purchase_price FROM products WHERE id = ?', [productId]);
  return p ? stockCost(p) : 0;
}

export type AdjustType = 'manual_in' | 'manual_out' | 'waste';

/** Manuel giriş/çıkış ve fire. Şubeler arası aktarım için `transferStock` kullanılır. `quantity` her zaman pozitiftir. */
export async function adjustStock(
  db: Db,
  input: {
    productId: number; type: AdjustType; quantity: number; branchId?: number; unitCost?: number; description?: string;
    /** Girişte partinin SKT/lot bilgisi */
    expiryDate?: Day | null; batchNumber?: string | null;
    /** Çıkışta belirli bir parti */
    batchId?: number;
  },
): Promise<void> {
  if (!(input.quantity > 0)) throw new AppError('Miktar sıfırdan büyük olmalıdır.');
  const incoming = input.type === 'manual_in';
  await db.tx(async (tx) => {
    const cost = input.unitCost !== undefined ? input.unitCost * 100 : await currentCost(tx, input.productId);
    await applyMovement(tx, {
      productId: input.productId,
      branchId: input.branchId,
      type: input.type,
      quantity: incoming ? input.quantity : -input.quantity,
      unitCostX100: incoming ? cost : undefined,
      pieces: incoming ? [singlePiece(input.quantity, cost, input)] : undefined,
      batchId: incoming ? undefined : input.batchId,
      referenceType: 'manual',
      description: input.description,
    });
  });
}

export interface MovementFilter {
  productId?: number;
  branchId?: number;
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
  if (filter.branchId) {
    where.push('m.branch_id = ?');
    params.push(filter.branchId);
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
    `SELECT m.*, p.name AS product_name, p.unit, br.name AS branch_name FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN branches br ON br.id = m.branch_id
      WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
    params,
  );
}

export interface CountLine {
  productId: number;
  /** Kullanıcının ekranda gördüğü şube stoku; bu arada değiştiyse sayım reddedilir. */
  systemQuantity: number;
  countedQuantity: number;
}
/** Onaylanan sayım: her satır saklanır, farklar tek işlemde düzeltme hareketine dönüşür. */
export async function saveStockCount(db: Db, input: { lines: CountLine[]; note?: string; branchId?: number }): Promise<number> {
  if (!input.lines.length) throw new AppError('Sayıma en az bir ürün ekleyin.');
  if (new Set(input.lines.map((l) => l.productId)).size !== input.lines.length) {
    throw new AppError('Aynı ürün sayımda iki kez yer alamaz.');
  }
  return db.tx(async (tx) => {
    const now = Date.now();
    const branchId = input.branchId ?? (await getSettings(tx)).activeBranchId;
    const { lastId: countId } = await tx.run('INSERT INTO stock_counts (branch_id, note, day, created_at) VALUES (?,?,?,?)', [
      branchId, blankToNull(input.note), toDay(now), now,
    ]);
    for (const line of input.lines) {
      const product = await tx.get<{ name: string; unit: string }>('SELECT name, unit FROM products WHERE id = ?', [line.productId]);
      if (!product) throw new AppError('Ürün bulunamadı.', 'not_found');
      if (line.countedQuantity !== 0) assertQuantity(line.countedQuantity, product.unit, product.name);
      const current = await getBranchStock(tx, line.productId, branchId);
      if (current !== line.systemQuantity) {
        throw new AppError(
          `${product.name}: sayım sırasında stok değişti (${formatQty(line.systemQuantity)} → ${formatQty(current)}). Ürünü yeniden sayın.`,
          'stale_count',
          { productId: line.productId, stock: current },
        );
      }
      const difference = line.countedQuantity - line.systemQuantity;
      let movementId: number | null = null;
      if (difference !== 0) {
        ({ movementId } = await applyMovement(tx, {
          productId: line.productId,
          branchId,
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
  branch_id: number;
  branch_name: string;
  note: string | null;
  day: string;
  created_at: number;
  item_count: number;
  difference_count: number;
}
export const listStockCounts = (db: Db, branchId?: number): Promise<StockCountSummary[]> =>
  db.all(
    `SELECT c.*, br.name AS branch_name, COUNT(i.id) AS item_count, COALESCE(SUM(i.counted_quantity <> i.system_quantity), 0) AS difference_count
       FROM stock_counts c JOIN branches br ON br.id = c.branch_id LEFT JOIN stock_count_items i ON i.count_id = c.id
      WHERE ? IS NULL OR c.branch_id = ? GROUP BY c.id ORDER BY c.id DESC`,
    [branchId ?? null, branchId ?? null],
  );
export const getStockCountItems = (db: Db, countId: number) =>
  db.all<{ id: number; product_id: number; product_name: string; unit: string; system_quantity: number; counted_quantity: number }>(
    `SELECT i.*, p.name AS product_name, p.unit FROM stock_count_items i JOIN products p ON p.id = i.product_id
      WHERE i.count_id = ? ORDER BY p.search_name`,
    [countId],
  );

/** Hareketler, toplam stok, şube stoku ve parti kalanlarının tutarlılığını denetler; sorunlu ürünleri döner. */
export const verifyStockIntegrity = (db: Db) =>
  db.all<{ id: number; name: string; stock_quantity: number; movement_total: number; batch_total: number }>(
    `WITH parts AS (
        SELECT product_id, branch_id, SUM(moved) AS moved, SUM(stocked) AS stocked, SUM(batched) AS batched FROM (
          SELECT product_id, branch_id, SUM(quantity) AS moved, 0 AS stocked, 0 AS batched FROM stock_movements GROUP BY product_id, branch_id
          UNION ALL SELECT product_id, branch_id, 0, quantity, 0 FROM product_stock
          UNION ALL SELECT product_id, branch_id, 0, 0, SUM(remaining) FROM product_batches WHERE remaining > 0 GROUP BY product_id, branch_id
        ) GROUP BY product_id, branch_id),
      totals AS (SELECT product_id, SUM(moved) AS moved, SUM(stocked) AS stocked, SUM(batched) AS batched,
          MAX(stocked <> moved OR MAX(0, stocked) <> batched) AS broken FROM parts GROUP BY product_id)
      SELECT p.id, p.name, p.stock_quantity, COALESCE(t.moved, 0) AS movement_total, COALESCE(t.batched, 0) AS batch_total
        FROM products p LEFT JOIN totals t ON t.product_id = p.id
       WHERE p.stock_quantity <> COALESCE(t.moved, 0) OR p.stock_quantity <> COALESCE(t.stocked, 0) OR COALESCE(t.broken, 0)`,
  );
