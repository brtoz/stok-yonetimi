import { moneyToInput } from '@/lib/numbers';
import type { PaymentMethod } from '@/services/domain';

import { referenceFor, type ExpectedSale } from './moment';

export interface SplitRow { key: number; method: PaymentMethod; amount: string; reference: string }
/** Ödeme adımında yazılanlar */
export interface PaymentDraft { mode: 'single' | 'split'; method: PaymentMethod; reference: string; received: string; note: string; rows: SplitRow[] }

/** POS tutarı sepetten azsa satış büyük olasılıkla bölünmüş ödenmiştir; POS payı hazır gelir. */
const splitShare = (method: PaymentMethod, expected: ExpectedSale | undefined, total: number) =>
  (expected && expected.method === method && expected.amount < total ? moneyToInput(expected.amount) : '');

export const initialPayment = (expected: ExpectedSale | undefined, total: number): PaymentDraft => ({
  mode: 'single', method: expected?.method ?? 'cash', reference: referenceFor(expected, 'credit_card') ?? '', received: '', note: '',
  rows: [
    { key: 1, method: 'cash', amount: splitShare('cash', expected, total), reference: '' },
    { key: 2, method: 'credit_card', amount: splitShare('credit_card', expected, total), reference: referenceFor(expected, 'credit_card') ?? '' },
  ],
});
