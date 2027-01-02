import { isDay, toDay, type Day } from '@/lib/dates';
import { methodGroup, type SaleMethodGroup, type SalePaymentMethod } from '@/services/domain';
import { parseTimeText, timeOn } from '@/services/notifications';
import { saleMomentError } from '@/services/sales';

/** Satış zamanı alanının metni. Boş gün bugün, bugünde boş saat "şimdi" demektir. */
export interface MomentInput { day: Day | ''; time: string }
export const BACKDATE_NOW: MomentInput = { day: '', time: '' };

/** `at` yoksa satış kayıt anına yazılır; `error` varken kaydedilmez. */
export function readMoment({ day, time }: MomentInput, now = Date.now()): { past: boolean; at: number | undefined; error: string | null } {
  const today = toDay(now);
  const on = day || today;
  if (!time.trim()) {
    return on === today ? { past: false, at: undefined, error: null } : { past: true, at: undefined, error: 'Satışın saatini yazın. Yaklaşık saat yeterli.' };
  }
  const clock = parseTimeText(time);
  if (!clock) return { past: true, at: undefined, error: 'Saati 14:30 gibi yazın.' };
  const at = timeOn(on, clock);
  const error = saleMomentError(at, now);
  return { past: true, at: error ? undefined : at, error };
}

/** Mutabakattan açılan satışta POS satırının bilgileri */
export interface ExpectedSale {
  day: Day;
  branchId: number;
  amount: number;
  /** Raporda yöntem belli değilse boş */
  method?: SalePaymentMethod;
  reference?: string;
  timeMissing: boolean;
}
const METHODS: Record<SaleMethodGroup, SalePaymentMethod> = { cash: 'cash', card: 'credit_card', other: 'other', credit: 'credit' };

type LinkParams = Partial<Record<'day' | 'time' | 'branch' | 'method' | 'expected' | 'reference', string>>;
export function saleLinkParams(row: { day: Day; branchId: number; minutes: number | null; amount: number; group: SaleMethodGroup | null; number: string | null }): LinkParams {
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    day: row.day, branch: String(row.branchId), expected: String(row.amount),
    ...(row.minutes === null ? {} : { time: `${pad(Math.floor(row.minutes / 60))}:${pad(row.minutes % 60)}` }),
    ...(row.group ? { method: row.group } : {}), ...(row.number ? { reference: row.number } : {}),
  };
}
export function momentOf(params: LinkParams): { moment: MomentInput; expected?: ExpectedSale } {
  const { day = '' } = params;
  if (!isDay(day)) return { moment: BACKDATE_NOW };
  const moment = { day, time: (params.time && parseTimeText(params.time)) || '' };
  const amount = Number(params.expected);
  const branchId = Number(params.branch);
  if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(branchId) || branchId <= 0) return { moment };
  return {
    moment,
    expected: { day, branchId, amount, method: METHODS[params.method as SaleMethodGroup], reference: params.reference || undefined, timeMissing: !moment.time },
  };
}
/** Rapordaki işlem numarası yalnızca aynı yöntemle ödenen tutara yazılır. */
export const referenceFor = (expected: ExpectedSale | undefined, method: SalePaymentMethod): string | undefined =>
  expected && (!expected.method || methodGroup(expected.method) === methodGroup(method)) ? expected.reference : undefined;
