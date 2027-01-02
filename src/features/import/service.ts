import type { Db } from '@/db/types';
import type { Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { pacer, runSteps, type Job } from '@/lib/steps';
import type { Table } from '@/lib/xlsxRead';
import { createProduct, IMPORTED_PRICE, updateProduct, type ProductInput } from '@/services/products';
import { getSettings, updateSettings, type SavedImport } from '@/services/settings';
import { movementContext } from '@/services/stock';

import { productListFile, type StockInfo } from './files';
import { planSteps, type Catalog, type CatalogCategory, type CatalogProduct, type CategoryRef, type ImportOptions, type ImportPlan, type PlanRow, type ProductDraft } from './plan';
import { rememberSetup, type Layout } from './read';

/** Planın karşılaştırdığı kayıtlar; pasif ürün ve kategoriler dahil. */
export async function loadCatalog(db: Db): Promise<Catalog> {
  const rows = await db.all<Omit<CatalogProduct, 'barcodes'>>(
    `SELECT id, name, description, brand, image_path, category_id, group_id, unit, purchase_price, sale_price, discount_price, vat_rate, minimum_stock, maximum_stock,
            location, track_expiry, expiry_alert_days, stock_quantity, is_active, EXISTS (SELECT 1 FROM stock_movements m WHERE m.product_id = p.id) AS moved
       FROM products p ORDER BY search_name, id`);
  const products = rows.map((p): CatalogProduct => ({ ...p, barcodes: [] }));
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const b of await db.all<{ product_id: number; barcode: string }>('SELECT product_id, barcode FROM product_barcodes ORDER BY is_primary DESC, rowid')) {
    byId.get(b.product_id)?.barcodes.push(b.barcode);
  }
  const categories = await db.all<CatalogCategory>('SELECT id, name, parent_id, is_active, icon, color FROM categories ORDER BY id');
  return { products, categories, defaultVatRate: (await getSettings(db)).defaultVatRate };
}

export const loadSavedImports = async (db: Db): Promise<SavedImport[]> => {
  const saved = (await getSettings(db)).productImports;
  // Ayar yedekten de gelebilir; biçimi bozuk kayıt ekranı açılmaz yapmasın.
  return Array.isArray(saved) ? saved.filter((s) => s && typeof s.signature === 'string' && s.columns && typeof s.columns === 'object' && s.units && typeof s.units === 'object') : [];
};

export interface ImportRequest { table: Table; layout: Layout; options: ImportOptions; /** Kullanıcının önizlemede gördüğü plan */ plan: ImportPlan }
export interface ProductImportResult { created: number; updated: number; unchanged: number; rejected: number; merged: number; withStock: number; categories: number }

/** Planın veritabanına yazacağı her şey; uyarı metinleri dışında. */
const essence = (r: PlanRow) => JSON.stringify([r.line, r.status, r.productId, r.status === 'new' || r.status === 'update' ? r.draft : null, r.changes]);

/**
 * Planı tek işlemde yazar: ya hepsi ya hiçbiri. Yazmadan hemen önce plan güncel kayıtlarla yeniden kurulur;
 * önizlemeden sonra bir şey değiştiyse `plan_changed` hatası verir ve hiçbir şey yazılmaz.
 */
export async function importProducts(db: Db, { table, layout, options, plan }: ImportRequest, job: Job = {}): Promise<ProductImportResult> {
  const check = 0.15;
  const result = await db.tx(async (tx) => {
    const fresh = await runSteps(planSteps(table, layout, options, await loadCatalog(tx)), { signal: job.signal, onProgress: (r) => job.onProgress?.(r * check) });
    if (fresh.rows.length !== plan.rows.length || fresh.rows.some((r, i) => essence(r) !== essence(plan.rows[i]))) {
      throw new AppError('Önizlemeden sonra kayıtlar değişti, hiçbir şey yazılmadı. Listeyi yeniden kontrol edin.', 'plan_changed');
    }
    const { summary } = fresh;
    if (!summary.new && !summary.update) throw new AppError('Aktarılacak yeni ya da değişen ürün yok.', 'empty');

    const now = Date.now();
    const ids = new Map<string, number>();
    const resolve = (ref: CategoryRef): number | null => (typeof ref === 'string' ? ids.get(ref)! : ref);
    for (const { key, name, parent } of fresh.categories) {
      const { lastId } = await tx.run(
        `INSERT INTO categories (name, parent_id, created_at, icon, color)
         SELECT ?1, ?2, ?3, COALESCE((SELECT icon FROM categories WHERE id = ?2), 'cube-outline'), COALESCE((SELECT color FROM categories WHERE id = ?2), '#315CEB')`,
        [name, resolve(parent), now]);
      ids.set(key, lastId);
    }
    const toInput = ({ category, group, ...rest }: ProductDraft): ProductInput => ({ ...rest, categoryId: resolve(category), groupId: resolve(group) });

    const movement = summary.withStock ? await movementContext(tx, options.branchId) : undefined;
    const pace = pacer(job);
    const writes = fresh.rows.filter((r) => r.status === 'new' || r.status === 'update');
    for (const [index, row] of writes.entries()) {
      if (row.status === 'new') await createProduct(tx, toInput(row.draft!), { movement, now });
      else await updateProduct(tx, row.productId!, toInput(row.draft!), { source: IMPORTED_PRICE, now });
      if (pace.due()) await pace.rest(check + ((index + 1) / writes.length) * (1 - check));
    }
    const setup = { layout, purchaseVat: options.purchaseVat, saleVat: options.saleVat, units: options.units };
    await updateSettings(tx, { productImports: rememberSetup(table, setup, await loadSavedImports(tx)) });
    return {
      created: summary.new, updated: summary.update, unchanged: summary.unchanged, rejected: summary.rejected, merged: summary.merged, withStock: summary.withStock, categories: fresh.categories.length,
    };
  });
  job.onProgress?.(1);
  return result;
}

/** Bütün ürünlerin (pasifler dahil) Excel listesi; aktarımla geri okunur. */
export async function exportProductList(db: Db): Promise<Uint8Array> {
  const { products, categories } = await loadCatalog(db);
  if (!products.length) throw new AppError('Dışa aktarılacak ürün yok.');
  const rows = await db.all<{ product_id: number; expiry_date: Day | null; batch_number: string | null }>(
    `SELECT product_id, MIN(expiry_date) AS expiry_date, MIN(batch_number) AS batch_number FROM product_batches WHERE remaining > 0
      GROUP BY product_id HAVING COUNT(DISTINCT COALESCE(expiry_date, '') || '|' || COALESCE(batch_number, '')) = 1`);
  return productListFile({
    products, categories: new Map(categories.map((c) => [c.id, c.name])),
    batches: new Map(rows.map((r): [number, StockInfo] => [r.product_id, { expiry: r.expiry_date, batch: r.batch_number }])),
  });
}
