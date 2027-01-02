import type { BatchLine, PurchaseCart, VatMode } from '@/features/batches/purchaseLines';
import { readCart, type CartLine, type DiscountKind } from '@/features/transactions/cart';
import type { ExpectedSale, MomentInput } from '@/features/transactions/moment';
import type { PaymentDraft, SplitRow } from '@/features/transactions/payment';
import { readBatchLine } from '@/features/batches/purchaseLines';
import type { DraftType } from '@/lib/drafts';
import { formatMoney } from '@/lib/numbers';
import { PAYMENT_METHODS, SALE_PAYMENT_METHODS, type PaymentMethod } from '@/services/domain';
import type { PaymentState } from '@/services/purchases';

/** Ürünün adı yalnızca silinmiş ürünü anlatmak içindir; kalan bilgiler devam ederken veritabanından okunur. */
export interface CountDraftLine { productId: number; name: string; unit: string; system: number; counted: string; notice?: string }
export interface CountDraft { branchId: number; note: string; lines: CountDraftLine[] }
export interface SaleDraft {
  branchId: number;
  lines: CartLine[];
  discount: string;
  discountKind: DiscountKind;
  moment: MomentInput;
  expected?: ExpectedSale;
  payment: PaymentDraft | null;
  /** Veresiye defterinden önceki taslaklarda yoktur */
  customerId?: number | null;
}
export interface PurchaseDraft {
  cart: PurchaseCart;
  vatMode: VatMode;
  /** null: şube bilgisi henüz okunmadan yazıldı */
  branchId: number | null;
  supplierId: number | null;
  invoice: string;
  day: string;
  state: PaymentState;
  paidText: string;
  method: PaymentMethod;
  note: string;
}

type Check = (v: unknown) => boolean;
const text: Check = (v) => typeof v === 'string';
const flag: Check = (v) => typeof v === 'boolean';
const int: Check = (v) => Number.isSafeInteger(v);
const optional = (check: Check): Check => (v) => v === undefined || check(v);
const nullable = (check: Check): Check => (v) => v === null || check(v);
const oneOf = (...values: readonly unknown[]): Check => (v) => values.includes(v);
const filled = (check: Check): Check => (v) => Array.isArray(v) && v.length > 0 && v.every(check);
/** Tipe alan eklenip buraya yazılmazsa derleme hata verir. */
const shape = <T>(fields: { [K in keyof Required<T>]: Check }) => (v: unknown): v is T =>
  typeof v === 'object' && v !== null && Object.entries<Check>(fields).every(([key, check]) => check((v as Record<string, unknown>)[key]));

const method = oneOf(...PAYMENT_METHODS);
const saleMethod = oneOf(...SALE_PAYMENT_METHODS);
const moment = shape<MomentInput>({ day: text, time: text });
const expected = shape<ExpectedSale>({ day: text, branchId: int, amount: int, method: optional(saleMethod), reference: optional(text), timeMissing: flag });
const payment = shape<PaymentDraft>({
  mode: oneOf('single', 'split'), method: saleMethod, reference: text, received: text, note: text,
  paidNow: optional(text), paidMethod: optional(method),
  rows: filled(shape<SplitRow>({ key: int, method: saleMethod, amount: text, reference: text })),
});

export const COUNT_DRAFT: DraftType<CountDraft> = {
  kind: 'count', version: 1,
  valid: shape<CountDraft>({
    branchId: int, note: text, lines: filled(shape<CountDraftLine>({ productId: int, name: text, unit: text, system: int, counted: text, notice: optional(text) })),
  }),
};
export const SALE_DRAFT: DraftType<SaleDraft> = {
  kind: 'sale', version: 1,
  valid: shape<SaleDraft>({
    branchId: int, discount: text, discountKind: oneOf('amount', 'percent'), moment, expected: optional(expected), payment: nullable(payment), customerId: optional(nullable(int)),
    lines: filled(shape<CartLine>({ productId: int, name: text, unit: text, qty: text, price: text, discount: text, discountKind: oneOf('amount', 'percent'), listPrice: optional(int) })),
  }),
};
export const PURCHASE_DRAFT: DraftType<PurchaseDraft> = {
  kind: 'purchase', version: 1,
  valid: shape<PurchaseDraft>({
    vatMode: oneOf('included', 'excluded'), branchId: nullable(int), supplierId: nullable(int), invoice: text, day: text, state: oneOf('paid', 'partial', 'unpaid'),
    paidText: text, method, note: text,
    cart: shape<PurchaseCart>({
      last: nullable(int),
      lines: filled(shape<BatchLine>({
        key: int, productId: int, name: text, unit: text, qty: text, unitPrice: text, total: text, basis: oneOf('unit', 'total'),
        expiry: text, batch: text, dated: flag, vatRate: int, listPrice: nullable(int),
      })),
    }),
  }),
};

export type DraftKind = 'count' | 'sale' | 'purchase';
/** Öneri satırında içeriği tanıtan kısa metin */
export function describeDraft(kind: string, content: CountDraft | SaleDraft | PurchaseDraft): string {
  if (kind === 'count') return `${(content as CountDraft).lines.length} ürün`;
  if (kind === 'sale') {
    const { lines, discount, discountKind } = content as SaleDraft;
    return `${lines.length} ürün, ${formatMoney(readCart(lines, discount, discountKind).totals.total)}`;
  }
  const { cart, vatMode } = content as PurchaseDraft;
  const total = cart.lines.reduce((sum, l) => sum + readBatchLine(l, vatMode).total, 0);
  return `${new Set(cart.lines.map((l) => l.productId)).size} ürün, ${formatMoney(total)}`;
}
