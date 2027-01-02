import { moneyToInput, parseMoney } from '@/lib/numbers';
import { methodGroup, type PaymentMethod, type SalePaymentMethod } from '@/services/domain';
import type { PaymentInput } from '@/services/sales';

import { referenceFor, type ExpectedSale } from './moment';

export interface SplitRow { key: number; method: SalePaymentMethod; amount: string; reference: string }
/** Ödeme adımında yazılanlar */
export interface PaymentDraft {
  mode: 'single' | 'split'; method: SalePaymentMethod; reference: string; received: string; note: string; rows: SplitRow[];
  /** Veresiye satışta şimdi alınan kısım; veresiye defterinden önceki taslaklarda yoktur */
  paidNow?: string;
  paidMethod?: PaymentMethod;
}

/** POS tutarı sepetten azsa satış büyük olasılıkla bölünmüş ödenmiştir; POS payı hazır gelir. */
const splitShare = (method: SalePaymentMethod, expected: ExpectedSale | undefined, total: number) =>
  (expected && expected.method === method && expected.amount < total ? moneyToInput(expected.amount) : '');

export const initialPayment = (expected: ExpectedSale | undefined, total: number): PaymentDraft => ({
  mode: 'single', method: expected?.method ?? 'cash', reference: referenceFor(expected, 'credit_card') ?? '', received: '', note: '',
  rows: [
    { key: 1, method: 'cash', amount: splitShare('cash', expected, total), reference: '' },
    { key: 2, method: 'credit_card', amount: splitShare('credit_card', expected, total), reference: referenceFor(expected, 'credit_card') ?? '' },
  ],
  // POS'tan geçen pay şimdi alınmıştır; veresiye satırında ise kalanı alınmıştır.
  paidNow: expected && expected.amount < total ? moneyToInput(expected.method === 'credit' ? total - expected.amount : expected.amount) : '',
  paidMethod: expected?.method && expected.method !== 'credit' ? expected.method : 'cash',
});

export const hasCredit = (value: PaymentDraft): boolean => (value.mode === 'single' ? value.method === 'credit' : value.rows.some((r) => r.method === 'credit'));
/** Sepetteki Veresiye düğmesi: bölünmüş ödemede veresiye satırı zaten varsa yazılanlar korunur. */
export const withCredit = (value: PaymentDraft): PaymentDraft => (hasCredit(value) ? value : { ...value, mode: 'single', method: 'credit' });

/** Yazılanlardan kaydedilecek ödemeler. `valid`, müşteri seçiminden bağımsızdır. */
export function readPayment(value: PaymentDraft, total: number, expected?: ExpectedSale) {
  const { mode, method, reference, received, rows, paidNow = '', paidMethod = 'cash' } = value;
  const onCredit = mode === 'single' && method === 'credit';
  const refOf = (m: SalePaymentMethod, slip: string) => (methodGroup(m) === 'card' ? slip : referenceFor(expected, m));
  const amounts = rows.map((r) => (r.amount.trim() ? parseMoney(r.amount) : 0));
  const badAmount = amounts.some((a) => a === null || a < 0);
  const remaining = total - amounts.reduce<number>((sum, a) => sum + (a ?? 0), 0);

  const now = onCredit && paidNow.trim() ? parseMoney(paidNow) : 0;
  const paidNowError = now === null || now < 0 ? 'Geçersiz tutar' : now > total ? 'Satış tutarından fazla' : null;
  const taken = paidNowError ? 0 : now!;
  const payments: PaymentInput[] = (onCredit
    ? [{ method: paidMethod, amount: taken, reference: refOf(paidMethod, reference) }, { method, amount: total - taken, reference: refOf(method, '') }]
    : mode === 'single' ? [{ method, amount: total, reference: refOf(method, reference) }]
      : rows.map((r, i) => ({ method: r.method, amount: amounts[i] ?? 0, reference: methodGroup(r.method) === 'card' ? r.reference : expected?.method ? referenceFor(expected, r.method) : undefined }))
  ).filter((p) => p.amount > 0);

  const credit = payments.filter((p) => p.method === 'credit').reduce((sum, p) => sum + p.amount, 0);
  // Veresiyede alınan tutar zaten elle yazılır; para üstü ayrıca sorulmaz.
  const cashDue = onCredit ? 0 : payments.filter((p) => p.method === 'cash').reduce((sum, p) => sum + p.amount, 0);
  const cash = received.trim() ? parseMoney(received) : null;
  const cashInvalid = cashDue > 0 && received.trim() !== '' && (cash === null || cash < cashDue);
  const change = cashDue > 0 && cash !== null && cash > cashDue ? cash - cashDue : 0;
  const repeated = payments.filter((p) => p.method === 'credit').length > 1;
  return {
    payments, credit, taken, paidNowError, amounts, badAmount, remaining, cash, cashDue, cashInvalid, change,
    valid: !cashInvalid && !paidNowError && !repeated && (mode === 'single' || (!badAmount && remaining === 0)),
  };
}
