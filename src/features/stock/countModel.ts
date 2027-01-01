import { AppError } from '@/lib/errors';
import { addOne, parseQty, QTY } from '@/lib/numbers';
import { isFractional } from '@/services/domain';
import type { Product } from '@/services/products';
import type { CountLine } from '@/services/stock';

export interface DraftLine {
  product: Product;
  /** Satırın eklendiği anda sayılan şubenin sistem stoku */
  system: number;
  counted: string;
  /** Sayım sürerken stok değiştiyse kullanıcıya gösterilen uyarı */
  notice?: string;
}

/** Okutulan her adet sayımı bir artırır; tartılan üründe miktar elle girilir. */
export function addScanned(lines: DraftLine[], product: Product): DraftLine[] {
  const existing = lines.find((l) => l.product.id === product.id);
  const line = existing ?? { product, system: product.branch_stock, counted: '' };
  const counted = isFractional(product.unit) ? line.counted : addOne(line.counted, product.unit);
  return [{ ...line, counted, notice: undefined }, ...lines.filter((l) => l !== existing)];
}
export function addPicked(lines: DraftLine[], product: Product): DraftLine[] {
  const existing = lines.find((l) => l.product.id === product.id);
  return [existing ?? { product, system: product.branch_stock, counted: '' }, ...lines.filter((l) => l !== existing)];
}

export function lineError(line: DraftLine): string | null {
  const value = parseQty(line.counted, line.product.unit);
  if (value === null || value < 0) return 'Sayılan miktarı girin (yoksa 0).';
  return !isFractional(line.product.unit) && value % QTY ? `${line.product.unit} birimi için tam sayı girin.` : null;
}
export const difference = (line: DraftLine): number | null => {
  const value = parseQty(line.counted, line.product.unit);
  return value === null || value < 0 ? null : value - line.system;
};

/** Stoku değişen satırlar yeni stokla yenilenir; önceki sayım artık geçersiz olduğu için yeniden istenir. */
export function refreshLines(lines: DraftLine[], levels: Map<number, number>): { lines: DraftLine[]; changed: number } {
  let changed = 0;
  const next = lines.map((line) => {
    const system = levels.get(line.product.id);
    if (system === undefined || system === line.system) return line;
    changed++;
    const before = line.counted.trim();
    return { ...line, system, counted: '', notice: `Sayım sırasında stok değişti. Yeniden sayın${before ? ` (önceki sayımınız ${before})` : ''}.` };
  });
  // Yenilenen satırlar gözden kaçmasın diye başa alınır.
  return { changed, lines: changed ? [...next.filter((l, i) => l !== lines[i]), ...next.filter((l, i) => l === lines[i])] : lines };
}

/** Sayım başka şubeye alınır: raftaki sayım aynı kalır, sistem stoku yeni şubeden okunur. */
export const moveLines = (lines: DraftLine[], levels: Map<number, number>): DraftLine[] =>
  lines.map((line) => ({ ...line, system: levels.get(line.product.id) ?? 0, notice: undefined }));

export const toCountLines = (lines: DraftLine[]): CountLine[] =>
  lines.map((l) => {
    const countedQuantity = parseQty(l.counted, l.product.unit);
    if (countedQuantity === null || lineError(l)) throw new AppError(`${l.product.name}: sayılan miktarı girin.`);
    return { productId: l.product.id, systemQuantity: l.system, countedQuantity };
  });
