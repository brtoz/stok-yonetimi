import { parseDayText } from '@/lib/dates';
import { addOne, moneyToInput, removeVat } from '@/lib/numbers';
import type { Product } from '@/services/products';
import type { Settings } from '@/services/settings';
import { readPurchaseLine, type PurchaseLine } from '@/features/transactions/cart';

/** Alış satırı. Aynı ürün, farklı SKT'lerle birden çok satırda olabilir; satırı `key` ayırır. */
export interface BatchLine extends PurchaseLine {
  key: number;
  expiry: string;
  batch: string;
  /** SKT ve parti no alanları açık mı */
  dated: boolean;
  vatRate: number;
  /** Fiyat elle yazılmadıysa ürünün kayıtlı (KDV dahil) alış fiyatı */
  listPrice: number | null;
}
/** Fiyatlar faturadan nasıl okunup yazılıyor? */
export type VatMode = Settings['purchaseVat'];
export interface PurchaseCart {
  lines: BatchLine[];
  /** Son eklenen satır; aynı barkod yeniden okununca miktarı bu satıra yazılır. */
  last: number | null;
}
export const EMPTY_CART: PurchaseCart = { lines: [], last: null };

/** Elle girilmeyen alan (birim ya da toplam) diğerinden yazılır. */
const sync = <T extends PurchaseLine>(line: T): T => {
  const read = readPurchaseLine(line);
  if (read.error) return line;
  return line.basis === 'unit' ? { ...line, total: moneyToInput(read.total) } : { ...line, unitPrice: moneyToInput(read.netUnit) };
};
const listPriceText = (price: number | null, vatRate: number, mode: VatMode) => (price === null ? '' : moneyToInput(mode === 'excluded' ? removeVat(price, vatRate) : price));
const nextKey = (lines: BatchLine[]) => Math.max(0, ...lines.map((l) => l.key)) + 1;

export function addToCart({ lines, last }: PurchaseCart, p: Pick<Product, 'id' | 'name' | 'unit' | 'purchase_price' | 'track_expiry' | 'vat_rate'>, mode: VatMode = 'included'): PurchaseCart {
  const same = lines.filter((l) => l.productId === p.id);
  const target = same.find((l) => l.key === last) ?? same.at(-1);
  if (target) {
    return { last: target.key, lines: lines.map((l) => (l === target ? sync({ ...l, qty: addOne(l.qty, l.unit) }) : l)) };
  }
  const listPrice = p.purchase_price > 0 ? p.purchase_price : null;
  const line = sync<BatchLine>({
    key: nextKey(lines), productId: p.id, name: p.name, unit: p.unit, qty: '1', unitPrice: listPriceText(listPrice, p.vat_rate, mode), total: '', basis: 'unit',
    expiry: '', batch: '', dated: !!p.track_expiry, vatRate: p.vat_rate, listPrice,
  });
  return { lines: [...lines, line], last: line.key };
}

/** Aynı ürünün başka SKT'li miktarı için, birim fiyatı aynı olan yeni satır */
export function splitLine({ lines, last }: PurchaseCart, key: number): PurchaseCart {
  const index = lines.findIndex((l) => l.key === key);
  if (index < 0) return { lines, last };
  const line = sync<BatchLine>({ ...lines[index], key: nextKey(lines), qty: '1', basis: 'unit', total: '', expiry: '', batch: '', dated: true });
  return { lines: [...lines.slice(0, index + 1), line, ...lines.slice(index + 1)], last: line.key };
}
export const patchLine = (cart: PurchaseCart, key: number, change: Partial<BatchLine>): PurchaseCart =>
  ({ ...cart, lines: cart.lines.map((l) => (l.key === key ? sync({ ...l, ...change, ...(change.basis ? { listPrice: null } : null) }) : l)) });
/** Giriş türü değişince elle yazılan tutarlar olduğu gibi kalır; kayıtlı fiyattan gelenler yeni türe çevrilir. */
export const setCartVat = (cart: PurchaseCart, mode: VatMode): PurchaseCart =>
  ({ ...cart, lines: cart.lines.map((l) => (l.listPrice === null ? l : sync({ ...l, unitPrice: listPriceText(l.listPrice, l.vatRate, mode) }))) });
export const removeLine = ({ lines, last }: PurchaseCart, key: number): PurchaseCart =>
  ({ lines: lines.filter((l) => l.key !== key), last: last === key ? null : last });

/** Boş metin "tarih yok" demektir; yazılmış ama okunamıyorsa hata döner. */
export function readExpiry(text: string): { day: string | null; error: string | null } {
  const day = parseDayText(text);
  return { day, error: text.trim() && !day ? 'Tarihi gün.ay.yıl olarak yazın.' : null };
}
/** Fiyat ve toplam her zaman KDV dahil döner; `netTotal` girilen türdeki satır tutarıdır. */
export const readBatchLine = (line: BatchLine, mode: VatMode = 'included') => {
  const expiry = readExpiry(line.expiry);
  return { ...readPurchaseLine(line, mode === 'excluded' ? line.vatRate : 0), expiryDate: expiry.day, expiryError: expiry.error };
};
