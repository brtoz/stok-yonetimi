import type { Db } from '@/db/types';
import { normalizeBarcode } from '@/lib/barcode';
import { moneyToInput, parseMoney, parseQty, QTY, qtyToInput, unitProfit } from '@/lib/numbers';
import { isFractional, type Unit } from '@/services/domain';
import { effectivePrice, type Product, type ProductInput } from '@/services/products';
import type { Settings } from '@/services/settings';
import { BATCH_ORDER } from '@/services/stock';

/** Form alanları metin tutar; `readForm` hepsini tek yerde denetleyip servis girdisine çevirir. */
export interface ProductForm {
  image: string | null;
  name: string;
  /** İlki birincil barkod */
  barcodes: string[];
  brand: string;
  description: string;
  categoryId: number | null;
  groupId: number | null;
  unit: Unit;
  purchase: string;
  sale: string;
  discount: string;
  /** Yüzde olarak: "20" */
  vat: string;
  initial: string;
  minimum: string;
  maximum: string;
  location: string;
}
export type FormErrors = Partial<Record<keyof ProductForm, string>>;

const percentToInput = (basisPoints: number) => moneyToInput(basisPoints).replace(/,?0+$/, '') || '0';
export const vatLabel = (basisPoints: number) => `%${basisPoints % 100 === 0 ? basisPoints / 100 : percentToInput(basisPoints)}`;
export const vatToInput = (basisPoints: number) => vatLabel(basisPoints).slice(1);

export const emptyForm = (settings: Settings, barcode?: string): ProductForm => ({
  image: null, name: '', barcodes: [barcode ? normalizeBarcode(barcode) : ''], brand: '', description: '', categoryId: null, groupId: null,
  unit: 'adet', purchase: '', sale: '', discount: '', vat: vatToInput(settings.defaultVatRate), initial: '', minimum: '', maximum: '', location: '',
});

export const formFromProduct = (p: Product, barcodes: string[]): ProductForm => ({
  image: p.image_path, name: p.name, barcodes: barcodes.length ? barcodes : [''], brand: p.brand ?? '', description: p.description ?? '',
  categoryId: p.category_id, groupId: p.group_id, unit: p.unit,
  purchase: moneyToInput(p.purchase_price), sale: moneyToInput(p.sale_price), discount: moneyToInput(p.discount_price),
  vat: vatToInput(p.vat_rate), initial: '', minimum: p.minimum_stock ? qtyToInput(p.minimum_stock) : '', maximum: qtyToInput(p.maximum_stock), location: p.location ?? '',
});

export function readForm(form: ProductForm): { input: ProductInput; errors: FormErrors } {
  const errors: FormErrors = {};
  const money = (key: 'purchase' | 'sale' | 'discount'): number | null => {
    if (!form[key].trim()) return null;
    const value = parseMoney(form[key]);
    if (value === null || value < 0) errors[key] = 'Geçerli bir tutar girin.';
    return value;
  };
  const quantity = (key: 'initial' | 'minimum' | 'maximum'): number | null => {
    if (!form[key].trim()) return null;
    const value = parseQty(form[key]);
    if (value === null || value < 0) errors[key] = 'Geçerli bir miktar girin.';
    else if (!isFractional(form.unit) && value % QTY !== 0) errors[key] = `Tam sayı girin (${form.unit}).`;
    return value;
  };

  if (!form.name.trim()) errors.name = 'Ürün adını girin.';
  const purchase = money('purchase');
  const sale = money('sale');
  const discount = money('discount');
  if (!form.sale.trim()) errors.sale = 'Satış fiyatını girin.';
  if (discount !== null && sale !== null && !errors.discount && discount >= sale) errors.discount = 'Satış fiyatından düşük olmalı.';
  // İki ondalıklı yüzde, baz puanla aynı ölçektedir: "20" -> 2000
  const vat = form.vat.trim() ? parseMoney(form.vat) : 0;
  if (vat === null || vat < 0 || vat > 10_000) errors.vat = '0 ile 100 arasında bir oran girin.';
  const initial = quantity('initial');
  const minimum = quantity('minimum');
  const maximum = quantity('maximum');
  if (maximum !== null && !errors.maximum && maximum < (minimum ?? 0)) errors.maximum = 'Minimum stoktan küçük olamaz.';

  return {
    errors,
    input: {
      name: form.name, barcodes: form.barcodes, description: form.description, brand: form.brand, imagePath: form.image,
      categoryId: form.categoryId, groupId: form.groupId, unit: form.unit, purchasePrice: purchase ?? 0, salePrice: sale ?? 0, discountPrice: discount,
      vatRate: vat ?? 0, minimumStock: minimum ?? 0, maximumStock: maximum, location: form.location, initialStock: initial ?? 0,
    },
  };
}

export interface CostBasis {
  /** Kuruş cinsinden birim maliyet */
  unitCost: number;
  label: string;
}
/**
 * Sıradaki satışın yazacağı birim maliyet. Stok varken alış fiyatını elle
 * değiştirmek maliyeti değiştirmez; stok yokken `purchasePrice` esas alınır.
 */
export function costBasis(product: Pick<Product, 'stock_quantity' | 'avg_cost_x100'> | undefined, purchasePrice: number, method: Settings['costMethod'], fifoCostX100?: number | null): CostBasis {
  if (product && product.stock_quantity > 0) {
    if (method === 'fifo' && fifoCostX100 != null) return { unitCost: Math.round(fifoCostX100 / 100), label: 'FIFO, sıradaki parti' };
    if (product.avg_cost_x100 > 0) return { unitCost: Math.round(product.avg_cost_x100 / 100), label: 'ağırlıklı ortalama' };
  }
  return { unitCost: purchasePrice, label: 'alış fiyatı' };
}

/** FIFO yönteminde ilk tüketilecek partinin birim maliyeti */
export const getFifoCost = async (db: Db, productId: number): Promise<number | null> =>
  (await db.get<{ cost: number }>(
    `SELECT b.unit_cost_x100 AS cost FROM product_batches b LEFT JOIN stock_movements m ON m.id = b.movement_id
      WHERE b.product_id = ? AND b.remaining > 0 ORDER BY ${BATCH_ORDER} LIMIT 1`, [productId]))?.cost ?? null;

/** Raporlarla aynı KDV esasına göre birim kâr ve marj; indirim varsa indirimli fiyattan. */
export function priceProfit(price: { sale: number; discount: number | null; vatRate: number }, unitCost: number, profitVat: Settings['profitVat']) {
  const net = (value: number) => (profitVat === 'excluded' ? (value * 10_000) / (10_000 + price.vatRate) : value);
  const sale = effectivePrice({ sale_price: price.sale, discount_price: price.discount });
  const { profit, margin } = unitProfit(net(sale), net(unitCost));
  return { profit: Math.round(profit), margin };
}
