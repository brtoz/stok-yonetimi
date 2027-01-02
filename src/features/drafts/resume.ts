import type { Db } from '@/db/types';
import { setCartVat } from '@/features/batches/purchaseLines';
import { vatLabel } from '@/features/products/formModel';
import { refreshLines, type DraftLine } from '@/features/stock/countModel';
import { readQty } from '@/features/transactions/cart';
import { readMoment, type ExpectedSale } from '@/features/transactions/moment';
import { getProducts } from '@/features/transactions/queries';
import { formatDay, toDay } from '@/lib/dates';
import { listDrafts, readDraft, removeDraft, type Draft, type DraftType } from '@/lib/drafts';
import { formatMoney, formatQty, moneyToInput, parseMoney } from '@/lib/numbers';
import { listBranches } from '@/services/branches';
import { getCustomer } from '@/services/customers';
import { getSavedDrafts } from '@/services/drafts';
import { effectivePrice, type Product } from '@/services/products';
import { getSettings } from '@/services/settings';
import { listSuppliers } from '@/services/suppliers';

import { COUNT_DRAFT, describeDraft, PURCHASE_DRAFT, SALE_DRAFT, type CountDraft, type DraftKind, type PurchaseDraft, type SaleDraft } from './types';

export interface Resumed<T> {
  id: string;
  scope: string;
  content: T;
  /** Ara verildiğinden beri değişenler */
  notes: string[];
}
export interface OpenDraft { id: string; kind: DraftKind; savedAt: number; summary: string; expected?: ExpectedSale }

const TYPES = { count: COUNT_DRAFT, sale: SALE_DRAFT, purchase: PURCHASE_DRAFT };

/** Yarım kalan işler. Kaydı tamamlanmış ama dosyası silinememiş olanlar burada ayıklanır. */
export async function listOpenDrafts(db: Db, kind?: DraftKind): Promise<OpenDraft[]> {
  const types = (kind ? [TYPES[kind]] : Object.values(TYPES)) as DraftType<CountDraft | SaleDraft | PurchaseDraft>[];
  const settings = await getSettings(db);
  const drafts = listDrafts(types, settings.draftScope);
  const saved = await getSavedDrafts(db, drafts.map((d) => d.id));
  const open = drafts.filter((d) => !saved.has(d.id));
  drafts.filter((d) => saved.has(d.id)).forEach((d) => removeDraft(d.kind, d.id));
  const branches = open.length ? await listBranches(db) : [];
  return open.map((d) => {
    const branch = branches.length > 1 ? branches.find((b) => b.id === d.content.branchId) : undefined;
    return {
      id: d.id, kind: d.kind as DraftKind, savedAt: d.savedAt, summary: `${branch ? `${branch.name}, ` : ''}${describeDraft(d.kind, d.content)}`,
      expected: 'expected' in d.content ? d.content.expected : undefined,
    };
  });
}

async function find<T>(db: Db, type: DraftType<T>, id: string): Promise<Draft<T> | null> {
  const draft = readDraft(type, id);
  if (!draft || draft.scope !== (await getSettings(db)).draftScope) return null;
  return (await getSavedDrafts(db, [id])).size ? null : draft;
}

const nameList = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` ve ${names.length - 3} ürün daha` : ''}`;
/** Çok satırlı değişikliklerde ekranı doldurmaz. */
const atMost = (notes: string[]) => (notes.length > 4 ? [...notes.slice(0, 4), `${notes.length - 4} üründe daha fiyat değişti.`] : notes);

async function findBranch(db: Db, branchId: number | null, subject: string) {
  const { activeBranchId } = await getSettings(db);
  const branches = await listBranches(db, true);
  const active = branches.find((b) => b.id === activeBranchId);
  const own = branches.find((b) => b.id === (branchId ?? activeBranchId));
  const multi = branches.filter((b) => b.is_active).length > 1;
  if (!own?.is_active) {
    return { branchId: activeBranchId, closed: own?.name ?? 'Şube', note: `${own?.name ?? 'Şube'} kapatılmış.${multi && active ? ` ${subject} ${active.name} için sürüyor.` : ''}` };
  }
  return { branchId: own.id, closed: null, note: multi && active && own.id !== active.id ? `${subject} ${own.name} için sürüyor, ana ekranda ${active.name} seçili.` : null };
}

async function findProducts(db: Db, lines: { productId: number; name: string }[], branchId: number) {
  const found = await getProducts(db, [...new Set(lines.map((l) => l.productId))], branchId);
  const products = new Map<number, Product>(found.filter((p) => p.is_active).map((p) => [p.id, p]));
  const gone = [...new Set(lines.filter((l) => !products.has(l.productId)).map((l) => l.name))];
  return { products, notes: gone.length ? [`Silinen veya pasife alınan ürün çıkarıldı: ${nameList(gone)}.`] : [] };
}

export async function resumeCount(db: Db, id: string): Promise<Resumed<Omit<CountDraft, 'lines'> & { lines: DraftLine[] }> | null> {
  const draft = await find(db, COUNT_DRAFT, id);
  if (!draft) return null;
  const { content, scope } = draft;
  const branch = await findBranch(db, content.branchId, 'Sayım');
  const { products, notes } = await findProducts(db, content.lines, branch.branchId);
  if (branch.note) notes.unshift(branch.note);
  const again = (counted: string, reason: string) => `${reason} Yeniden sayın${counted.trim() ? ` (önceki sayımınız ${counted.trim()})` : ''}.`;
  const lines = content.lines.flatMap(({ productId, unit, system, counted, notice }): DraftLine[] => {
    const product = products.get(productId);
    if (!product) return [];
    // Başka rafta ya da başka birimle sayılan miktar yeni kayda taşınmaz.
    if (branch.closed) return [{ product, system: product.branch_stock, counted: '', notice: again(counted, `${branch.closed} kapatıldı.`) }];
    if (product.unit !== unit) return [{ product, system: product.branch_stock, counted: '', notice: again(counted, `Birim ${product.unit} oldu.`) }];
    return [{ product, system, counted, notice }];
  });
  const fresh = refreshLines(lines, new Map(lines.map((l) => [l.product.id, l.product.branch_stock])));
  if (fresh.changed) notes.push(`${fresh.changed} ürünün stoku değişti. Başa alınan bu ürünleri yeniden sayın.`);
  return { id, scope, notes, content: { branchId: branch.branchId, note: content.note, lines: fresh.lines } };
}

export async function resumeSale(db: Db, id: string): Promise<Resumed<SaleDraft> | null> {
  const draft = await find(db, SALE_DRAFT, id);
  if (!draft) return null;
  const { content, scope, savedAt } = draft;
  const branch = await findBranch(db, content.branchId, 'Satış');
  const { products, notes } = await findProducts(db, content.lines, branch.branchId);
  if (branch.note) notes.unshift(branch.note);
  // Yalnız saat yazılmışsa "bugün" taslağın yazıldığı gündür.
  const moment = content.moment.time.trim() && !content.moment.day ? { ...content.moment, day: toDay(savedAt) } : content.moment;
  const { past } = readMoment(moment);
  if (!past && toDay(savedAt) !== toDay()) notes.push(`Sepet ${formatDay(toDay(savedAt))} günü hazırlandı, satış bugüne yazılır. O gün yapıldıysa Tarih alanını değiştirin.`);

  const prices: string[] = [];
  const short: string[] = [];
  const lines = content.lines.flatMap((line) => {
    const product = products.get(line.productId);
    if (!product) return [];
    const listPrice = effectivePrice(product);
    const next = { ...line, name: product.name, unit: product.unit, listPrice };
    if (line.listPrice !== undefined && line.listPrice !== listPrice) {
      // Elle yazılan fiyat ve geçmiş satışın fiyatı, satıcının bildiği fiyattır.
      if (past || parseMoney(line.price) !== line.listPrice) prices.push(`${product.name}: kayıtlı fiyat ${formatMoney(listPrice)} oldu, sepetteki fiyat değişmedi.`);
      else { next.price = moneyToInput(listPrice); prices.push(`${product.name}: fiyat ${formatMoney(line.listPrice)} yerine ${formatMoney(listPrice)} oldu.`); }
    }
    if (line.unit !== product.unit) notes.push(`${product.name}: birim ${product.unit} oldu, miktarı kontrol edin.`);
    if ((readQty(next.qty, next.unit) ?? 0) > product.branch_stock) short.push(`${product.name} (stok ${formatQty(product.branch_stock, product.unit)})`);
    return [next];
  });
  notes.push(...atMost(prices));
  if (short.length) notes.push(`Stok sepetteki miktara yetmiyor: ${nameList(short)}.`);
  const customer = content.customerId ? await getCustomer(db, content.customerId) : null;
  if (content.customerId && !customer?.is_active) notes.push('Seçtiğiniz müşteri arşivlenmiş, yeniden seçin.');
  return { id, scope, notes, content: { ...content, branchId: branch.branchId, moment, lines, customerId: customer?.is_active ? customer.id : null } };
}

export async function resumePurchase(db: Db, id: string): Promise<Resumed<PurchaseDraft> | null> {
  const draft = await find(db, PURCHASE_DRAFT, id);
  if (!draft) return null;
  const { content, scope, savedAt } = draft;
  const branch = await findBranch(db, content.branchId, 'Alış');
  const { products, notes } = await findProducts(db, content.cart.lines, branch.branchId);
  if (branch.note) notes.unshift(branch.note);

  const supplierGone = content.supplierId !== null && !(await listSuppliers(db)).some((s) => s.id === content.supplierId);
  if (supplierGone) notes.push('Seçtiğiniz tedarikçi silinmiş, yeniden seçin.');
  const day = content.day > toDay() ? toDay() : content.day;
  if (day !== toDay() && day === toDay(savedAt)) notes.push(`Alış tarihi ${formatDay(day)} olarak kaldı.`);

  const prices = new Set<string>();
  const lines = content.cart.lines.flatMap((line) => {
    const product = products.get(line.productId);
    if (!product) return [];
    const listPrice = line.listPrice !== null && product.purchase_price > 0 ? product.purchase_price : line.listPrice;
    if (listPrice !== line.listPrice) prices.add(`${product.name}: kayıtlı alış fiyatı ${formatMoney(line.listPrice!)} yerine ${formatMoney(listPrice!)} oldu.`);
    if (content.vatMode === 'excluded' && product.vat_rate !== line.vatRate) prices.add(`${product.name}: KDV oranı ${vatLabel(product.vat_rate)} oldu, toplam buna göre yenilendi.`);
    if (line.unit !== product.unit) notes.push(`${product.name}: birim ${product.unit} oldu, miktarı kontrol edin.`);
    return [{ ...line, name: product.name, unit: product.unit, vatRate: product.vat_rate, listPrice }];
  });
  notes.push(...atMost([...prices]));
  return {
    id, scope, notes,
    content: { ...content, branchId: branch.branchId, supplierId: supplierGone ? null : content.supplierId, day, cart: setCartVat({ lines, last: content.cart.last }, content.vatMode) },
  };
}
