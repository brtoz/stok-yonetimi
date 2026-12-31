/** Ortak alan tipleri ve Türkçe etiketleri. */
export const PAYMENT_METHODS = ['cash', 'credit_card', 'debit_card', 'transfer', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Nakit',
  credit_card: 'Kredi kartı',
  debit_card: 'Banka kartı',
  transfer: 'Havale/EFT',
  other: 'Diğer',
};

/** POS raporları kredi/banka kartı ayrımı yapmayabildiği için mutabakat bu gruplarla yapılır. */
export type MethodGroup = 'cash' | 'card' | 'other';
export const METHOD_GROUP_LABELS: Record<MethodGroup, string> = { cash: 'Nakit', card: 'Kart', other: 'Diğer' };
export const methodGroup = (method: PaymentMethod): MethodGroup =>
  method === 'cash' ? 'cash' : method === 'credit_card' || method === 'debit_card' ? 'card' : 'other';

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
