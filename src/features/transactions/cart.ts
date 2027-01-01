import { addVat, lineTotal, parseMoney, parseQty, QTY, qtyToInput } from '@/lib/numbers';
import { isFractional } from '@/services/domain';
import { calculateCart, type SaleLineInput } from '@/services/sales';

export type DiscountKind = 'amount' | 'percent';
export interface CartLine {
  productId: number;
  name: string;
  unit: string;
  qty: string;
  price: string;
  discount: string;
  discountKind: DiscountKind;
  /** Eklendiği andaki kayıtlı satış fiyatı; yarım kalan satışta değişikliği göstermek için */
  listPrice?: number;
}

/** Boş metin indirim yok demektir; geçersizse veya tutarı aşıyorsa null. */
export function readDiscount(text: string, kind: DiscountKind, base: number): number | null {
  if (!text.trim()) return 0;
  const value = parseMoney(text.replace('%', ''));
  if (value === null || value < 0) return null;
  const amount = kind === 'percent' ? Math.round((base * value) / 10_000) : value;
  return amount > base ? null : amount;
}

/** Geçerli, birime uygun ve pozitif miktar; değilse null. */
export function readQty(text: string, unit: string): number | null {
  const value = parseQty(text, unit);
  return value === null || value <= 0 || (!isFractional(unit) && value % QTY !== 0) ? null : value;
}
export const qtyError = (text: string, unit: string): string | null =>
  readQty(text, unit) !== null ? null : !isFractional(unit) && (parseQty(text, unit) ?? 0) > 0 ? `${unit} için tam sayı girin` : 'Geçerli bir miktar girin';

/** Kesirli birimlerde 100 g'lık, diğerlerinde birer adım. */
export const qtyStep = (unit: string): number => (isFractional(unit) ? QTY / 10 : QTY);
export function stepQty(text: string, unit: string, direction: 1 | -1): string {
  const step = qtyStep(unit);
  return qtyToInput(Math.max(step, (parseQty(text, unit) ?? 0) + direction * step));
}

export function readCart(lines: CartLine[], discountText: string, discountKind: DiscountKind) {
  const errors: Record<number, string> = {};
  const items: (SaleLineInput & { discount: number })[] = lines.map((line) => {
    const quantity = readQty(line.qty, line.unit);
    const unitPrice = parseMoney(line.price);
    if (quantity === null) errors[line.productId] = qtyError(line.qty, line.unit)!;
    else if (unitPrice === null || unitPrice < 0) errors[line.productId] = 'Geçerli bir birim fiyat girin';
    const safe = { productId: line.productId, quantity: quantity ?? 0, unitPrice: Math.max(0, unitPrice ?? 0) };
    const discount = readDiscount(line.discount, line.discountKind, lineTotal(safe.quantity, safe.unitPrice));
    if (discount === null) errors[line.productId] ??= 'İndirim satır tutarını aşamaz';
    return { ...safe, discount: discount ?? 0 };
  });
  const { beforeCartDiscount } = calculateCart(items);
  const discount = readDiscount(discountText, discountKind, beforeCartDiscount);
  return {
    items,
    errors,
    discount: discount ?? 0,
    discountError: discount === null ? 'İndirim sepet tutarını aşamaz' : null,
    totals: calculateCart(items, discount ?? 0),
    valid: lines.length > 0 && discount !== null && Object.keys(errors).length === 0,
  };
}

/** Müşterinin verebileceği yuvarlak tutarlar: 137,50 -> 140, 150, 200, 500 */
export function cashSuggestions(total: number): number[] {
  const rounded = [1000, 5000, 10_000, 20_000, 50_000].map((note) => Math.ceil(total / note) * note);
  return [...new Set(rounded)].filter((v) => v > total).sort((a, b) => a - b).slice(0, 4);
}

export interface PurchaseLine {
  productId: number;
  name: string;
  unit: string;
  qty: string;
  unitPrice: string;
  total: string;
  /** En son hangi alan elle girildi? Diğeri ondan hesaplanır. */
  basis: 'unit' | 'total';
}
/**
 * Toplamdan girilince satır tutarı faturadakiyle aynı kalır; yalnızca birim fiyat kuruşa yuvarlanır.
 * `addedVat` verilirse girilen tutarlar KDV hariçtir: `unitPrice` ve `total` yine KDV dahil döner.
 */
export function readPurchaseLine(line: PurchaseLine, addedVat = 0) {
  const quantity = readQty(line.qty, line.unit);
  const entered = parseMoney(line.basis === 'unit' ? line.unitPrice : line.total);
  const amount = entered !== null && entered >= 0 ? entered : null;
  const netUnit = amount === null ? null : line.basis === 'unit' ? amount : quantity ? Math.round((amount * QTY) / quantity) : null;
  const fromUnit = netUnit !== null && quantity ? lineTotal(quantity, netUnit) : 0;
  const netTotal = line.basis === 'total' && quantity && amount !== null ? amount : fromUnit;
  const error = quantity === null ? qtyError(line.qty, line.unit) : netUnit === null ? 'Geçerli bir fiyat girin' : null;
  // KDV satır tutarına eklenir, faturadaki gibi; birim fiyat bu toplamla uyuşmak zorundadır.
  const total = addVat(netTotal, addedVat);
  let unitPrice = netUnit === null ? null : addVat(netUnit, addedVat);
  if (addedVat && quantity && unitPrice !== null && (line.basis === 'total' || Math.abs(total * QTY - quantity * unitPrice) > (quantity + QTY) / 2)) {
    unitPrice = Math.round((total * QTY) / quantity);
  }
  return { quantity, unitPrice, total, netUnit, netTotal, error, rounded: line.basis === 'total' && !error && netTotal !== fromUnit };
}
