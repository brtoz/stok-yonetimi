import { formatMoney } from '@/lib/numbers';
import type { Tone } from '@/theme';

export interface BalanceView { /** Renk tek başına anlam taşımasın diye yön her zaman yazılır. */ label: 'Borcu' | 'Alacağı' | 'Borcu yok'; /** İşaretsiz tutar */ amount: string; tone: Tone }
/** Artı bakiye müşterinin borcu, eksi bakiye müşterinin dükkândan alacağıdır. */
export const balanceView = (balance: number): BalanceView => ({
  label: balance > 0 ? 'Borcu' : balance < 0 ? 'Alacağı' : 'Borcu yok',
  amount: formatMoney(Math.abs(balance)),
  tone: balance > 0 ? 'warning' : balance < 0 ? 'primary' : 'success',
});
export const balanceText = (balance: number): string => {
  const view = balanceView(balance);
  return balance ? `${view.label} ${view.amount}` : view.label;
};
