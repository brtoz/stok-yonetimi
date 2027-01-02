import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { PAYMENT_LABELS, type PaymentMethod } from '@/services/domain';

import { balanceText } from './labels';

/** Uluslararası biçim, yalnız rakam. Başında ülke kodu yoksa Türkiye numarası sayılır; anlaşılmazsa null. */
export function whatsappNumber(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  const international = phone.trim().startsWith('+') ? digits : digits.startsWith('00') ? digits.slice(2) : null;
  // +90 0532 … yazımındaki fazla sıfır atılır.
  if (international?.startsWith('900') && international.length === 13) return `90${international.slice(3)}`;
  if (international) return international.length >= 8 && international.length <= 15 ? international : null;
  const local = digits.replace(/^0/, '');
  if (local.length === 10 && !local.startsWith('0')) return `90${local}`;
  return digits.length === 12 && digits.startsWith('90') ? digits : null;
}
/** Ülke koduyla yazılmış Türkiye numarası başında + olmadan aranamaz; anlaşılmayan numara (ör. 444'lü) yazıldığı gibi aranır. */
export function dialNumber(phone: string): string {
  const number = whatsappNumber(phone);
  return number ? `+${number}` : phone.replace(/[^\d+]/g, '');
}

const sign = (text: string, businessName: string) => [text, businessName.trim()].filter(Boolean).join('\n');

export function balanceMessage(customer: { name: string; balance: number }, businessName: string): string {
  const { name, balance } = customer;
  const amount = formatMoney(Math.abs(balance));
  const body = balance > 0 ? `veresiye hesabınızda kalan tutar ${amount}. Uygun olduğunuzda ödeyebilirsiniz.`
    : balance < 0 ? `hesabınızda ${amount} alacağınız görünüyor.` : 'veresiye hesabınızda borç görünmüyor.';
  return sign(`Merhaba ${name}, ${body} Teşekkür ederiz.`, businessName);
}

export interface MoneySlip { kind: 'collection' | 'payback'; name: string; amount: number; method: PaymentMethod; reference?: string | null; at: number; /** Kayıttan sonraki bakiye */ balance: number }
/** Müşteriye gönderilebilen kısa bilgi metni; mali belge değildir. */
export function slipText(slip: MoneySlip, businessName: string): string {
  return sign([
    slip.kind === 'collection' ? 'Tahsilat bilgisi' : 'Para iadesi bilgisi',
    slip.name,
    formatDateTime(slip.at),
    `${slip.kind === 'collection' ? 'Alınan' : 'Geri verilen'}: ${formatMoney(slip.amount)} (${PAYMENT_LABELS[slip.method]}${slip.reference ? `, slip no ${slip.reference}` : ''})`,
    balanceText(slip.balance),
    'Bilgi amaçlıdır, mali belge yerine geçmez.',
  ].join('\n'), businessName);
}
