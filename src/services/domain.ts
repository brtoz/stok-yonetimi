/** Ortak alan tipleri ve Türkçe etiketleri. */
import { searchKey } from '@/lib/text';

export const PAYMENT_METHODS = ['cash', 'credit_card', 'debit_card', 'transfer', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
/** Veresiye yalnızca satışta geçerlidir: para değil alacaktır; alışta, tahsilatta ve para iadesinde kullanılamaz. */
export type SalePaymentMethod = PaymentMethod | 'credit';
export const SALE_PAYMENT_METHODS: readonly SalePaymentMethod[] = [...PAYMENT_METHODS, 'credit'];
export const isMoneyMethod = (method: string): method is PaymentMethod => (PAYMENT_METHODS as readonly string[]).includes(method);
export const PAYMENT_LABELS: Record<SalePaymentMethod, string> = {
  cash: 'Nakit',
  credit_card: 'Kredi kartı',
  debit_card: 'Banka kartı',
  transfer: 'Havale/EFT',
  other: 'Diğer',
  credit: 'Veresiye',
};

/** POS raporları kredi/banka kartı ayrımı yapmayabildiği için mutabakat bu gruplarla yapılır. */
export type MethodGroup = 'cash' | 'card' | 'other';
export type SaleMethodGroup = MethodGroup | 'credit';
export const METHOD_GROUP_LABELS: Record<SaleMethodGroup, string> = { cash: 'Nakit', card: 'Kart', other: 'Diğer', credit: 'Veresiye' };
export function methodGroup(method: PaymentMethod): MethodGroup;
export function methodGroup(method: SalePaymentMethod): SaleMethodGroup;
export function methodGroup(method: SalePaymentMethod): SaleMethodGroup {
  return method === 'cash' || method === 'credit' ? method : method === 'credit_card' || method === 'debit_card' ? 'card' : 'other';
}
/** Kasa raporundaki ödeme tipi veresiye satışı mı anlatıyor? Yanında para yöntemi yazıyorsa ("Açık hesap nakit") borç değil, kasaya giren paradır. */
export const isCreditText = (text: string | null): boolean => /^(?!.*(tahsil|nakit|\bcash\b|(kredi|banka) kart|\bpos\b)).*(veresiye|acik hesap)/.test(searchKey(text ?? ''));

/** İadenin müşteriye nasıl geri verildiği; veresiye satışta bir kısmı ya da tamamı borçtan düşülür. */
export const refundLabel = (r: { refund_method: PaymentMethod; return_total: number; return_credit: number }): string =>
  r.return_credit === 0 ? PAYMENT_LABELS[r.refund_method] : r.return_credit === r.return_total ? 'Borçtan düşüldü' : `${PAYMENT_LABELS[r.refund_method]} ve borçtan düşüldü`;

/** `customer_facts` satır türleri */
export type CustomerEntryKind = 'collection' | 'opening' | 'correction' | 'payback';
export type CustomerFactKind = 'sale' | 'cancel' | 'return' | CustomerEntryKind | `${CustomerEntryKind}_cancel`;
export const CUSTOMER_FACT_LABELS: Record<CustomerFactKind, string> = {
  sale: 'Veresiye satış',
  cancel: 'Satış iptali',
  return: 'İade',
  collection: 'Tahsilat',
  opening: 'Defterden devir',
  correction: 'Düzeltme',
  payback: 'Para iadesi',
  collection_cancel: 'Tahsilat iptali',
  opening_cancel: 'Devir iptali',
  correction_cancel: 'Düzeltme iptali',
  payback_cancel: 'Para iadesi iptali',
};

export type MovementType =
  | 'purchase' | 'sale' | 'sale_cancel' | 'return_in' | 'return_out' | 'manual_in' | 'manual_out'
  | 'count_surplus' | 'count_shortage' | 'waste' | 'transfer_in' | 'transfer_out';
export const MOVEMENT_LABELS: Record<MovementType, string> = {
  purchase: 'Alış',
  sale: 'Satış',
  sale_cancel: 'Satış iptali',
  return_in: 'Müşteri iadesi',
  return_out: 'Alış iptali / tedarikçiye iade',
  manual_in: 'Manuel giriş',
  manual_out: 'Manuel çıkış',
  count_surplus: 'Sayım fazlası',
  count_shortage: 'Sayım eksiği',
  waste: 'Fire / bozulma',
  transfer_in: 'Transfer girişi',
  transfer_out: 'Transfer çıkışı',
};

export type Unit = 'adet' | 'paket' | 'koli' | 'kg' | 'g' | 'litre' | 'ml' | 'metre';
export const UNITS: { value: Unit; label: string; fractional: boolean }[] = [
  { value: 'adet', label: 'Adet', fractional: false },
  { value: 'paket', label: 'Paket', fractional: false },
  { value: 'koli', label: 'Koli', fractional: false },
  { value: 'kg', label: 'Kilogram', fractional: true },
  { value: 'g', label: 'Gram', fractional: false },
  { value: 'litre', label: 'Litre', fractional: true },
  { value: 'ml', label: 'Mililitre', fractional: false },
  { value: 'metre', label: 'Metre', fractional: true },
];
export const isFractional = (unit: string): boolean => UNITS.find((u) => u.value === unit)?.fractional ?? true;

export type SaleStatus = 'completed' | 'partially_returned' | 'returned' | 'cancelled';
export const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  completed: 'Tamamlandı',
  partially_returned: 'Kısmi iade',
  returned: 'İade edildi',
  cancelled: 'İptal edildi',
};

export type StockStatus = 'ok' | 'critical' | 'out';
export const STOCK_STATUS_LABELS: Record<StockStatus, string> = { ok: 'Stokta', critical: 'Kritik', out: 'Tükendi' };
/** Minimum seviye tanımlı değilse (0) kritik uyarısı üretilmez. */
export const stockStatus = (stock: number, minimum: number): StockStatus =>
  stock <= 0 ? 'out' : minimum > 0 && stock <= minimum ? 'critical' : 'ok';
