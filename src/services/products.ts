import type { Db, SqlValue } from '@/db/types';
import { normalizeBarcode } from '@/lib/barcode';
import type { Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { blankToNull, likePattern, searchKey } from '@/lib/text';

import type { Unit } from './domain';
import { applyMovement, singlePiece, type MovementContext } from './stock';

export interface Product {
  id: number;
  name: string;
  description: string | null;
  brand: string | null;
  /** products/ klasöründeki dosya adı; ui/ProductImage çözer. */
  image_path: string | null;
  category_id: number | null;
  group_id: number | null;
  category_name: string | null;
  category_color: string | null;
  category_icon: string | null;
  group_name: string | null;
  barcode: string | null;
  unit: Unit;
  /** Son alış fiyatı (kuruş) */
  purchase_price: number;
  sale_price: number;
  discount_price: number | null;
  vat_rate: number;
  minimum_stock: number;
  maximum_stock: number | null;
  location: string | null;
  /** Bütün şubelerin toplamı */
  stock_quantity: number;
  /** Etkin şubenin (veya filtrede verilen şubenin) stoku */
  branch_stock: number;
  track_expiry: number;
  /** null: ayarlardaki genel süre */
  expiry_alert_days: number | null;
  avg_cost_x100: number;
  is_active: number;
  created_at: number;
  updated_at: number;
}

export interface ProductInput {
  name: string;
  /** İlk barkod birincil sayılır. */
  barcodes: string[];
  description?: string | null;
  brand?: string | null;
  imagePath?: string | null;
  categoryId?: number | null;
  groupId?: number | null;
  unit: Unit;
  purchasePrice: number;
  salePrice: number;
  discountPrice?: number | null;
  vatRate: number;
  minimumStock: number;
  maximumStock?: number | null;
  location?: string | null;
  trackExpiry?: boolean;
  expiryAlertDays?: number | null;
  /** Aşağıdakiler yalnızca yeni üründe kullanılır; stok etkin şubeye yazılır. */
  initialStock?: number;
  initialExpiry?: Day | null;
  initialBatchNumber?: string | null;
}

export const effectivePrice = (p: Pick<Product, 'sale_price' | 'discount_price'>): number => p.discount_price ?? p.sale_price;

const ACTIVE_BRANCH = "COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'activeBranchId'), 1)";
const select = (branchId?: number) => `SELECT p.*, b.barcode,
  COALESCE((SELECT quantity FROM product_stock ps WHERE ps.product_id = p.id AND ps.branch_id = ${branchId === undefined ? ACTIVE_BRANCH : Math.trunc(branchId)}), 0) AS branch_stock, c.name AS category_name, c.color AS category_color, c.icon AS category_icon, g.name AS group_name
  FROM products p
  LEFT JOIN product_barcodes b ON b.product_id = p.id AND b.is_primary = 1
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN categories g ON g.id = p.group_id`;

export const PRODUCT_SORTS = {
  name: { label: 'Ada göre', sql: 'p.search_name' },
  barcode: { label: 'Barkoda göre', sql: 'b.barcode IS NULL, b.barcode' },
  category: { label: 'Kategoriye göre', sql: 'c.name IS NULL, c.name, p.search_name' },
  stock: { label: 'Stok miktarına göre', sql: 'p.stock_quantity' },
  purchase: { label: 'Alış fiyatına göre', sql: 'p.purchase_price' },
  sale: { label: 'Satış fiyatına göre', sql: 'COALESCE(p.discount_price, p.sale_price)' },
  created: { label: 'Eklenme tarihine göre', sql: 'p.created_at' },
} as const;
export type ProductSort = keyof typeof PRODUCT_SORTS;
export type StockFilter = 'all' | 'in' | 'out' | 'critical';

export interface ProductFilter {
  search?: string;
  categoryId?: number | null;
  groupId?: number;
  stock?: StockFilter;
  sort?: ProductSort;
  descending?: boolean;
  /** `branch_stock` bu şube için hesaplanır; stok filtresi de bu şubeye bakar */
  branchId?: number;
  /** Varsayılan: yalnızca aktif ürünler */
  archived?: boolean;
  limit?: number;
  offset?: number;
}

const STOCK_SQL: Record<StockFilter, string | null> = {
  all: null,
  in: 'p.stock_quantity > 0',
  out: 'p.stock_quantity <= 0',
  critical: 'p.stock_quantity > 0 AND p.minimum_stock > 0 AND p.stock_quantity <= p.minimum_stock',
};

function buildWhere(filter: ProductFilter) {
  const where = [`p.is_active = ${filter.archived ? 0 : 1}`];
  const params: SqlValue[] = [];
  const search = filter.search?.trim();
  if (search) {
    where.push(`(p.search_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM product_barcodes x WHERE x.product_id = p.id AND x.barcode LIKE ? ESCAPE '\\'))`);
    params.push(likePattern(searchKey(search)), likePattern(normalizeBarcode(search)));
  }
  if (filter.categoryId !== undefined) {
    where.push('p.category_id IS ?');
    params.push(filter.categoryId);
  }
  if (filter.groupId !== undefined) {
    where.push('p.group_id = ?');
    params.push(filter.groupId);
  }
  const stock = STOCK_SQL[filter.stock ?? 'all'];
  if (stock) {
    // Minimum seviye işletme toplamı için tanımlıdır; şubede yalnızca var/yok bilgisi süzülür.
    const byBranch = filter.branchId !== undefined && filter.stock !== 'critical';
    where.push(byBranch
      ? stock.replace('p.stock_quantity', `COALESCE((SELECT quantity FROM product_stock ps WHERE ps.product_id = p.id AND ps.branch_id = ${Math.trunc(filter.branchId!)}), 0)`)
      : stock);
  }
  return { sql: where.join(' AND '), params };
}

export function listProducts(db: Db, filter: ProductFilter = {}): Promise<Product[]> {
  const { sql, params } = buildWhere(filter);
  const direction = filter.descending ? 'DESC' : 'ASC';
  const sort = filter.sort ?? 'name';
  const parts = (sort === 'stock' && filter.branchId !== undefined ? 'branch_stock' : PRODUCT_SORTS[sort].sql).split(/, (?![^(]*\))/);
  const order = parts.map((part) => (part.includes('IS NULL') ? part : `${part} ${direction}`)).join(', ');
  return db.all<Product>(`${select(filter.branchId)} WHERE ${sql} ORDER BY ${order}, p.id LIMIT ? OFFSET ?`, [
    ...params, filter.limit ?? 100, filter.offset ?? 0,
  ]);
}
export async function countProducts(db: Db, filter: ProductFilter = {}): Promise<number> {
  const { sql, params } = buildWhere(filter);
  return (await db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM products p WHERE ${sql}`, params))!.n;
}
export const getProduct = (db: Db, id: number, branchId?: number) => db.get<Product>(`${select(branchId)} WHERE p.id = ?`, [id]);

/** Birincil veya alternatif barkod. Pasif ürünler de döner (is_active = 0). */
export const findByBarcode = (db: Db, barcode: string, branchId?: number) =>
  db.get<Product>(`${select(branchId)} WHERE p.id = (SELECT product_id FROM product_barcodes WHERE barcode = ?)`, [normalizeBarcode(barcode)]);

export async function getBarcodes(db: Db, productId: number): Promise<string[]> {
  const rows = await db.all<{ barcode: string }>(
    'SELECT barcode FROM product_barcodes WHERE product_id = ? ORDER BY is_primary DESC, rowid',
    [productId],
  );
  return rows.map((r) => r.barcode);
}

async function writeBarcodes(tx: Db, productId: number, input: string[], isNew = false): Promise<void> {
  const barcodes = [...new Set(input.map(normalizeBarcode).filter(Boolean))];
  if (!isNew) {
    const current = await getBarcodes(tx, productId);
    if (current.length === barcodes.length && current.every((code, i) => code === barcodes[i])) return;
  }
  const owner = barcodes.length ? await tx.get<{ id: number; name: string; barcode: string }>(
    `SELECT p.id, p.name, b.barcode FROM product_barcodes b JOIN products p ON p.id = b.product_id
      WHERE b.barcode IN (${barcodes.map(() => '?').join(',')}) AND p.id <> ? LIMIT 1`, [...barcodes, productId]) : null;
  if (owner) throw new AppError(`${owner.barcode} barkodu "${owner.name}" ürününde kayıtlı.`, 'duplicate_barcode', { productId: owner.id });
  if (!isNew) await tx.run('DELETE FROM product_barcodes WHERE product_id = ?', [productId]);
  if (!barcodes.length) return;
  await tx.run(`INSERT INTO product_barcodes (barcode, product_id, is_primary) VALUES ${barcodes.map(() => '(?,?,?)').join(',')}`,
    barcodes.flatMap((barcode, index) => [barcode, productId, index === 0 ? 1 : 0]));
}

const FIRST_PRICE = 'İlk kayıt';
const EDITED_PRICE = 'Ürün düzenleme';
export const IMPORTED_PRICE = 'Excel aktarımı';
/** Fiyat geçmişinde alıştan değil, kullanıcının verdiği fiyatların kaynağı */
export const MANUAL_PRICE_SOURCES = [FIRST_PRICE, EDITED_PRICE, IMPORTED_PRICE] as const;

export async function recordPrice(
  tx: Db, productId: number, kind: 'purchase' | 'sale' | 'discount', oldPrice: number | null, newPrice: number | null, source: string, now = Date.now(),
): Promise<void> {
  await recordPrices(tx, productId, [[kind, oldPrice, newPrice]], source, now);
}
async function recordPrices(tx: Db, productId: number, prices: ['purchase' | 'sale' | 'discount', number | null, number | null][], source: string, now: number): Promise<void> {
  const changed = prices.filter(([, before, after]) => before !== after);
  if (!changed.length) return;
  await tx.run(`INSERT INTO price_history (product_id, kind, old_price, new_price, source, created_at) VALUES ${changed.map(() => '(?,?,?,?,?,?)').join(',')}`,
    changed.flatMap(([kind, before, after]) => [productId, kind, before, after, source, now]));
}

async function validate(tx: Db, input: ProductInput): Promise<void> {
  if (!input.name.trim()) throw new AppError('Ürün adı boş bırakılamaz.');
  const amounts = [input.purchasePrice, input.salePrice, input.discountPrice ?? 0, input.vatRate, input.minimumStock, input.maximumStock ?? 0, input.initialStock ?? 0, input.expiryAlertDays ?? 0];
  if (amounts.some((n) => !Number.isSafeInteger(n) || n < 0)) throw new AppError('Fiyat ve miktarlar geçerli, negatif olmayan sayılar olmalıdır.');
  if (input.discountPrice != null && input.discountPrice >= input.salePrice) throw new AppError('İndirimli fiyat satış fiyatından düşük olmalıdır.');
  if (input.maximumStock != null && input.maximumStock < input.minimumStock) throw new AppError('Maksimum stok, minimum stoktan küçük olamaz.');
  if (input.groupId != null) {
    const group = await tx.get<{ parent_id: number | null }>('SELECT parent_id FROM categories WHERE id = ?', [input.groupId]);
    if (!group || group.parent_id === null || group.parent_id !== input.categoryId) throw new AppError('Ürün grubu seçilen kategoriye ait değil.');
  }
}

const columns = (input: ProductInput, now: number): Record<string, SqlValue> => ({
  name: input.name.trim(),
  search_name: searchKey(`${input.name} ${input.brand ?? ''}`),
  description: blankToNull(input.description),
  brand: blankToNull(input.brand),
  image_path: input.imagePath ?? null,
  category_id: input.categoryId ?? null,
  group_id: input.groupId ?? null,
  unit: input.unit,
  purchase_price: input.purchasePrice,
  sale_price: input.salePrice,
  discount_price: input.discountPrice ?? null,
  vat_rate: input.vatRate,
  minimum_stock: input.minimumStock,
  maximum_stock: input.maximumStock ?? null,
  location: blankToNull(input.location),
  track_expiry: input.trackExpiry ? 1 : 0,
  expiry_alert_days: input.expiryAlertDays ?? null,
  updated_at: now,
});

/** Toplu aktarımda bütün ürünlere aynı değerler verilir. */
export interface ProductWriteOptions {
  /** Başlangıç stokunun şubesi; verilmezse etkin şube */
  movement?: MovementContext;
  /** Fiyat değişikliğinin geçmişte görünen kaynağı */
  source?: string;
  now?: number;
}

export function createProduct(db: Db, input: ProductInput, { movement, now = Date.now() }: ProductWriteOptions = {}): Promise<number> {
  return db.tx(async (tx) => {
    await validate(tx, input);
    const row = { ...columns(input, now), avg_cost_x100: input.purchasePrice * 100, created_at: now };
    const keys = Object.keys(row);
    const { lastId: id } = await tx.run(
      `INSERT INTO products (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, Object.values(row));
    await writeBarcodes(tx, id, input.barcodes, true);
    await recordPrices(tx, id, [['purchase', null, input.purchasePrice], ['sale', null, input.salePrice], ['discount', null, input.discountPrice ?? null]], FIRST_PRICE, now);
    if (input.initialStock) {
      await applyMovement(tx, {
        productId: id, type: 'manual_in', quantity: input.initialStock, unitCostX100: input.purchasePrice * 100,
        pieces: [singlePiece(input.initialStock, input.purchasePrice * 100, { expiryDate: input.initialExpiry, batchNumber: input.initialBatchNumber })],
        referenceType: 'opening', description: 'Başlangıç stoku', context: movement, now,
      });
    }
    return id;
  });
}

export function updateProduct(db: Db, id: number, input: ProductInput, { source = EDITED_PRICE, now = Date.now() }: ProductWriteOptions = {}): Promise<void> {
  return db.tx(async (tx) => {
    await validate(tx, input);
    const old = await tx.get<Product>('SELECT * FROM products WHERE id = ?', [id]);
    if (!old) throw new AppError('Ürün bulunamadı.', 'not_found');
    if (old.unit !== input.unit) {
      const used = await tx.get('SELECT 1 AS x FROM stock_movements WHERE product_id = ? LIMIT 1', [id]);
      if (used) throw new AppError('Stok hareketi olan ürünün ölçü birimi değiştirilemez.');
    }
    const row: Record<string, SqlValue> = columns(input, now);
    // Stoku olmayan üründe maliyet, elle girilen alış fiyatından başlar.
    if (old.stock_quantity <= 0) row.avg_cost_x100 = input.purchasePrice * 100;
    else if (old.avg_cost_x100 === 0 && old.purchase_price === 0 && input.purchasePrice > 0) {
      // Maliyeti hiç girilmemiş stok, ilk yazılan alış fiyatıyla değerlenir.
      row.avg_cost_x100 = input.purchasePrice * 100;
      await tx.run('UPDATE product_batches SET unit_cost_x100 = ? WHERE product_id = ? AND remaining > 0 AND unit_cost_x100 = 0', [input.purchasePrice * 100, id]);
    }
    const keys = Object.keys(row);
    await tx.run(`UPDATE products SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(row), id]);
    await writeBarcodes(tx, id, input.barcodes);
    await recordPrices(tx, id, [
      ['purchase', old.purchase_price, input.purchasePrice], ['sale', old.sale_price, input.salePrice], ['discount', old.discount_price, input.discountPrice ?? null],
    ], source, now);
  });
}

/** Ürünler silinmez; geçmiş kayıtlar bozulmasın diye pasife alınır. */
export async function setProductActive(db: Db, id: number, active: boolean): Promise<void> {
  await db.run('UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?', [active ? 1 : 0, Date.now(), id]);
}

export interface PriceHistoryRow {
  id: number;
  kind: 'purchase' | 'sale' | 'discount';
  old_price: number | null;
  new_price: number | null;
  source: string;
  created_at: number;
}
export const listPriceHistory = (db: Db, productId: number) =>
  db.all<PriceHistoryRow>('SELECT * FROM price_history WHERE product_id = ? ORDER BY id DESC', [productId]);

export interface ProductStats {
  purchased_quantity: number;
  sold_quantity: number;
  last_purchase_day: string | null;
  last_sale_day: string | null;
  last_purchase_price: number | null;
}
/** İptal ve iadeler düşülmüş toplamlar. */
export async function getProductStats(db: Db, id: number): Promise<ProductStats> {
  return (await db.get<ProductStats>(
    `SELECT
      (SELECT COALESCE(SUM(i.quantity),0) FROM purchase_items i JOIN purchases p ON p.id=i.purchase_id WHERE i.product_id=?1 AND p.status='completed') AS purchased_quantity,
      (SELECT COALESCE(SUM(quantity),0) FROM sale_facts WHERE product_id=?1) AS sold_quantity,
      (SELECT MAX(p.purchase_day) FROM purchase_items i JOIN purchases p ON p.id=i.purchase_id WHERE i.product_id=?1 AND p.status='completed') AS last_purchase_day,
      (SELECT MAX(s.sale_day) FROM sale_items i JOIN sales s ON s.id=i.sale_id WHERE i.product_id=?1 AND s.status<>'cancelled') AS last_sale_day,
      (SELECT i.unit_price FROM purchase_items i JOIN purchases p ON p.id=i.purchase_id WHERE i.product_id=?1 AND i.unit_price > 0 AND p.status='completed' ORDER BY p.purchase_day DESC, i.id DESC LIMIT 1) AS last_purchase_price`,
    [id],
  ))!;
}
