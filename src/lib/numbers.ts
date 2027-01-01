/* Para: tam sayı kuruş. Miktar: tam sayı binde bir. Kayan nokta yalnızca ara hesapta kullanılır. */
import { isFractional } from '@/services/domain';

export const QTY = 1000;

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatMoney(kurus: number, withSymbol = true): string {
  const abs = Math.abs(Math.round(kurus));
  const text = `${groupThousands(String(Math.floor(abs / 100)))},${String(abs % 100).padStart(2, '0')}`;
  return `${kurus < 0 ? '-' : ''}${withSymbol ? '₺' : ''}${text}`;
}

export function formatQty(milli: number, unit?: string): string {
  const abs = Math.abs(Math.round(milli));
  const fraction = String(abs % QTY).padStart(3, '0').replace(/0+$/, '');
  const text = groupThousands(String(Math.floor(abs / QTY))) + (fraction ? `,${fraction}` : '');
  return `${milli < 0 ? '-' : ''}${text}${unit ? ` ${unit}` : ''}`;
}

export function formatPercent(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? '—' : `%${value.toFixed(digits).replace('.', ',')}`;
}

/** Form alanına yazılacak düz metin: 123450 -> "1234,5" yerine "1234,50". */
export function moneyToInput(kurus: number | null | undefined): string {
  return kurus == null ? '' : `${Math.floor(kurus / 100)},${String(kurus % 100).padStart(2, '0')}`;
}
export function qtyToInput(milli: number | null | undefined): string {
  return milli == null ? '' : formatQty(milli).replace(/\./g, '');
}

function parseScaled(input: string, decimals: number, loneDotIsThousands: boolean): number | null {
  let text = input.replace(/[\s₺]|TL|TRY/gi, '');
  if (!text) return null;
  const comma = text.lastIndexOf(',');
  const dot = text.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) {
    // Sonda gelen ayraç ondalıktır: 1.234,56 ve 1,234.56
    // Binlik grupları tam olmalı; "1.25,50" gibi bir yazım hatası başka bir tutara dönüşmesin.
    if (comma > dot) {
      if (!/^[+-]?\d+(\.\d{3})+,\d*$/.test(text)) return null;
      text = text.replace(/\./g, '').replace(',', '.');
    } else {
      if (!/^[+-]?\d+(,\d{3})+\.\d*$/.test(text)) return null;
      text = text.replace(/,/g, '');
    }
  } else if (comma >= 0) {
    text = text.replace(',', '.');
  } else if (dot >= 0) {
    const grouped = /^[+-]?[1-9]\d{0,2}(\.\d{3})+$/.test(text);
    if (grouped && (loneDotIsThousands || text.split('.').length > 2)) text = text.replace(/\./g, '');
  }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = text.replace(/^[+-]/, '').split('.');
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  const value = Number((whole || '0') + fraction.slice(0, decimals).padEnd(decimals, '0'));
  if (!Number.isSafeInteger(value) || value > 1e13) return null;
  return negative && value !== 0 ? -value : value;
}

/** "1.234,56", "1234.5", "12" -> kuruş. Geçersizse null. */
export const parseMoney = (input: string): number | null => parseScaled(input, 2, true);
/**
 * Tek noktanın anlamı birime bağlıdır: "1.250" kg -> 1,25 kg; "1.000" adet -> 1000 adet.
 * Tam sayılı birimde "1,000" iki türlü de okunabildiği için reddedilir.
 */
export function parseQty(input: string, unit: string): number | null {
  const fractional = isFractional(unit);
  if (!fractional && /,0{3}$/.test(input.trim()) && !input.includes('.')) return null;
  return parseScaled(input, 3, !fractional);
}
/** Yeniden okutulan ürünün miktarı bir artar. Yazılmış ama okunamayan miktar silinip 1 yapılmaz; kullanıcı düzeltsin diye durur. */
export function addOne(text: string, unit: string): string {
  const value = parseQty(text, unit);
  return value === null && text.trim() ? text : qtyToInput(Math.max(0, value ?? 0) + QTY);
}
/** Kesirli birimde "1.250" bin iki yüz elli diye de yazılmış olabilir; nasıl kaydedileceği alanın altında gösterilir. */
export function qtyReading(input: string, unit: string): string | null {
  if (!isFractional(unit) || !/^[1-9]\d{0,2}\.\d{3}$/.test(input.trim())) return null;
  return `${formatQty(parseQty(input, unit)!, unit)} olarak kaydedilir`;
}

export const lineTotal = (quantity: number, unitPrice: number): number => Math.round((quantity * unitPrice) / QTY);
/** KDV hariç tutarın KDV dahil karşılığı ve tersi; oran baz puandır. */
export const addVat = (net: number, vatRate: number): number => Math.round((net * (10_000 + vatRate)) / 10_000);
export const removeVat = (gross: number, vatRate: number): number => Math.round((gross * 10_000) / (10_000 + vatRate));
export const costTotal = (quantity: number, unitCostX100: number): number =>
  Math.round((quantity * unitCostX100) / (QTY * 100));

/** `total` kuruşu ağırlıklara göre, toplamı birebir koruyarak dağıtır (en büyük kalan yöntemi). */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const result = exact.map(Math.floor);
  let rest = total - result.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => ({ i, r: v - Math.floor(v) })).sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; rest > 0; k++, rest--) result[order[k % order.length].i]++;
  return result;
}

/** Brüt birim kâr ve marj; satış fiyatı 0 ise marj hesaplanmaz. */
export function unitProfit(salePrice: number, unitCost: number): { profit: number; margin: number | null } {
  const profit = salePrice - unitCost;
  return { profit, margin: salePrice > 0 ? (profit / salePrice) * 100 : null };
}
