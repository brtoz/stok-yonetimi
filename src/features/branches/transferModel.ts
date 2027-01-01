import { formatQty, parseQty, QTY, qtyToInput } from '@/lib/numbers';
import { isFractional } from '@/services/domain';

export interface TransferLine { productId: number; name: string; unit: string; qty: string }

/** Eklenen ya da yeniden okutulan ürün bir artar; çıkış şubesindeki stok aşılmaz. */
export function addToTransfer(lines: TransferLine[], product: Omit<TransferLine, 'qty' | 'productId'> & { id: number }, stock: number): { lines: TransferLine[]; refused?: string } {
  if (stock <= 0) return { lines, refused: `${product.name}: çıkış şubesinde stok yok.` };
  const existing = lines.find((l) => l.productId === product.id);
  // Okunamayan miktar 1 yapılmaz; satırdaki hata düzeltilsin.
  if (existing?.qty.trim() && parseQty(existing.qty, product.unit) === null) return { lines, refused: `${product.name}: yazılan miktarı düzeltin.` };
  const current = existing ? Math.max(0, parseQty(existing.qty, product.unit) ?? 0) : 0;
  if (current >= stock) return { lines, refused: `${product.name}: stokta yalnızca ${formatQty(stock, product.unit)} var.` };
  const qty = qtyToInput(Math.min(stock, current + QTY));
  return { lines: existing ? lines.map((l) => (l === existing ? { ...l, qty } : l)) : [{ productId: product.id, name: product.name, unit: product.unit, qty }, ...lines] };
}

export function readTransferLine(line: TransferLine, stock: number): { quantity: number; error: string | null } {
  const value = parseQty(line.qty, line.unit);
  if (value === null || value <= 0) return { quantity: 0, error: 'Geçerli bir miktar girin' };
  if (!isFractional(line.unit) && value % QTY !== 0) return { quantity: value, error: `${line.unit} için tam sayı girin` };
  return { quantity: value, error: value > stock ? (stock > 0 ? `En fazla ${formatQty(stock, line.unit)} aktarılabilir` : 'Çıkış şubesinde stok yok') : null };
}
