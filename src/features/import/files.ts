import { formatDayShort, isDay, toDay, type Day } from '@/lib/dates';
import { toPlainXlsx, type PlainCell, type PlainSheet, type PlainStyle } from '@/lib/export/xlsxWrite';
import { cellText } from '@/lib/tableFile';
import type { Cell, Table, TableRow } from '@/lib/xlsxRead';
import { UNITS } from '@/services/domain';

import { IMPORT_FIELDS, IMPORT_LABELS, type ImportField } from './fields';
import { EXAMPLE_PREFIX, type CatalogProduct, type ImportOptions, type ImportPlan } from './plan';
import type { Layout } from './read';
import { columnContext, MICRO, parseRow, readQuantity, unitOf, type ParsedRow } from './values';

/** Para başlığında birim yazar; okurken yok sayılır. */
const PRICES: ImportField[] = ['purchase', 'sale', 'discount'];
const STYLES: Partial<Record<ImportField, PlainStyle>> = { purchase: 'money', sale: 'money', discount: 'money', vat: 'percent', stock: 'number', minimum: 'number', maximum: 'number', expiry: 'day' };
const WIDTHS: Partial<Record<ImportField, number>> = { name: 36, barcode: 20, category: 18, group: 18, brand: 16, description: 30, expiry: 20 };
const column = (field: ImportField, suffix = PRICES.includes(field) ? ' (₺)' : '') => {
  const label = IMPORT_LABELS[field] + suffix;
  return { label, width: WIDTHS[field] ?? Math.max(12, label.length + 3), style: STYLES[field] ?? ('text' as const) };
};
const number = (value: number | null, per: number, style: PlainStyle): PlainCell => (value === null ? null : { value: value / per, style });

/* ---------- Ürün listesi ---------- */

/** SKT ve parti yalnızca eldeki malın tamamı tek partideyse bellidir. */
export interface StockInfo { expiry: Day | null; batch: string | null }
export interface ProductListSource {
  products: CatalogProduct[];
  categories: Map<number, string>;
  batches: Map<number, StockInfo>;
}
/** Bütün ürünler, aktarımın okuduğu sütunlarla. Pasif ürünler "Durum" sütununda yazar. */
export function productListFile({ products, categories, batches }: ProductListSource): Uint8Array {
  const name = (id: number | null) => (id === null ? null : categories.get(id) ?? null);
  const rows = products.map((p): PlainCell[] => {
    const info = batches.get(p.id);
    const cells: Record<ImportField, PlainCell> = {
      name: p.name, barcode: p.barcodes.join('; '), category: name(p.category_id), group: name(p.group_id), brand: p.brand, unit: p.unit,
      purchase: number(p.purchase_price, 100, 'money'), sale: number(p.sale_price, 100, 'money'), discount: number(p.discount_price, 100, 'money'),
      vat: number(p.vat_rate, 10_000, 'percent'), stock: number(p.stock_quantity, 1000, 'number'), minimum: number(p.minimum_stock, 1000, 'number'),
      maximum: number(p.maximum_stock, 1000, 'number'), location: p.location, description: p.description,
      expiry: info?.expiry && isDay(info.expiry) ? { day: info.expiry } : null, batch: info?.batch ?? null,
    };
    return [...IMPORT_FIELDS.map((f) => cells[f]), p.is_active ? 'Aktif' : 'Pasif'];
  });
  return toPlainXlsx('Ürün listesi', [{ title: 'Ürünler', columns: [...IMPORT_FIELDS.map((f) => column(f)), { label: 'Durum', width: 10, style: 'text' }], rows }]);
}

/* ---------- Boş şablon ---------- */

const HELP: Record<ImportField, string> = {
  name: 'Zorunlu.',
  barcode: 'Birden çok barkodu aynı hücreye araya noktalı virgül koyarak yazın.',
  category: 'Uygulamada yoksa oluşturulur.',
  group: 'Kategorinin altındaki grup. Uygulamada yoksa oluşturulur.',
  brand: 'İsteğe bağlı.',
  unit: `${UNITS.map((u) => u.value).join(', ')}. Boşsa adet sayılır.`,
  purchase: 'KDV dahil birim alış fiyatı. Stokun maliyeti bununla hesaplanır.',
  sale: 'Zorunlu. KDV dahil birim satış fiyatı.',
  discount: 'Satış fiyatından düşük olmalı. İndirim yoksa boş bırakın.',
  vat: '1, 10 ya da 20. Boşsa ayarlardaki varsayılan oran kullanılır.',
  stock: 'Yalnızca yeni ürünlerde başlangıç stoku olarak yazılır. Kayıtlı ürünün stoku değişmez.',
  minimum: 'Stok bu miktara inince uyarılırsınız.',
  maximum: 'İsteğe bağlı.',
  location: 'Ürünün rafı ya da dükkândaki yeri.',
  description: 'İsteğe bağlı.',
  expiry: 'Eldeki malın son kullanma tarihi. Gün.ay.yıl olarak yazın.',
  batch: 'İsteğe bağlı.',
};
export function templateFile(today: Day = toDay()): Uint8Array {
  const expiry = `${Number(today.slice(0, 4)) + 1}-12-31`;
  const tl = (value: number): PlainCell => ({ value, style: 'money' });
  const qty = (value: number): PlainCell => ({ value, style: 'number' });
  const vat = (value: number): PlainCell => ({ value, style: 'percent' });
  const example = (cells: Partial<Record<ImportField, PlainCell>>) => IMPORT_FIELDS.map((f) => (f === 'name' ? `${EXAMPLE_PREFIX} - ${String(cells.name)}` : cells[f] ?? null));
  const rows = [
    example({ name: 'Bisküvi 100 g', barcode: '8690000000012', category: 'Atıştırmalık', group: 'Bisküvi', brand: 'Marka adı', unit: 'adet', purchase: tl(12.5), sale: tl(17.9), discount: tl(15.9), vat: vat(0.01), stock: qty(48), minimum: qty(12), maximum: qty(120), location: 'Raf 3', description: 'Kakaolu', expiry: { day: expiry }, batch: 'P-1024' }),
    example({ name: 'Su 0,5 L', barcode: '8690000000036; 8690000000043', category: 'İçecek', group: 'Su', unit: 'adet', purchase: tl(4), sale: tl(10), vat: vat(0.01), stock: qty(240) }),
    example({ name: 'Beyaz peynir', category: 'Şarküteri', unit: 'kg', purchase: tl(220), sale: tl(320), vat: vat(0.01), stock: qty(7.25), minimum: qty(2) }),
  ];
  const help: PlainSheet = {
    title: 'Nasıl doldurulur', columns: [{ label: 'Sütun', width: 24, style: 'text' }, { label: 'Ne yazılır', width: 80, style: 'wrap' }],
    rows: [
      ...IMPORT_FIELDS.map((f): PlainCell[] => [IMPORT_LABELS[f], HELP[f]]),
      ['Örnek satırlar', `“${EXAMPLE_PREFIX}” ile başlayan satırlar aktarılmaz. Silebilir ya da üzerlerine yazabilirsiniz.`],
    ],
  };
  return toPlainXlsx('Ürün aktarım şablonu', [{ title: 'Ürünler', columns: IMPORT_FIELDS.map((f) => column(f)), rows }, help]);
}

/* ---------- Aktarılmayan satırlar ---------- */

const raw = (cell: Cell | undefined): PlainCell => {
  if (cell === undefined) return null;
  if (typeof cell === 'number') return { value: cell, style: 'number' };
  if (typeof cell === 'string') return cell;
  return cell.day && isDay(cell.day) && cell.minutes === null ? { day: cell.day } : cellText(cell);
};
/** Barkod metin yazılır; basamağı eksik sayı, yeniden aktarımda geçerli barkod sanılmasın diye kısaltılmış kalır. */
const code = (cell: Cell | undefined): string =>
  typeof cell === 'object' && cell.day ? formatDayShort(cell.day) : typeof cell === 'number' && cell >= 1e15 ? cell.toExponential().replace('e', 'E') : cellText(cell).trim();

/** İki türlü okunabildiği için reddedilen sayı, öteki satırlar olmadan geçerli görünür; düzeltilmeden okunmasın diye işaretlenir. */
const unread = (cell: Cell | undefined, ambiguous: RegExp): PlainCell => {
  const text = typeof cell === 'number' ? String(cell).replace('.', ',') : cellText(cell).trim();
  return ambiguous.test(text) ? `${text} ?` : raw(cell);
};
const ANY_NUMBER = /^\d[\d.,]*$/;
const LONE_SEPARATOR = /^[1-9]\d{0,2}[.,]\d{3}$/;
/** Aktarılamayan satırlar dosyadaki değerleriyle, düzeltilip yeniden aktarılabilecek biçimde. Yoksa null. */
export function rejectedFile(plan: ImportPlan, table: Table, { header, mapping }: Layout, options: Pick<ImportOptions, 'purchaseVat' | 'saleVat'>): Uint8Array | null {
  const rejected = new Map(plan.rows.filter((r) => r.status === 'rejected').map((r) => [r.line, r]));
  if (!rejected.size) return null;
  const fields = IMPORT_FIELDS.filter((f) => mapping[f]?.length);
  const excluded = (f: ImportField) => (f === 'purchase' ? options.purchaseVat : PRICES.includes(f) ? options.saleVat : 'included') === 'excluded';
  const columns = fields.map((f) => {
    const made = column(f, excluded(f) ? ' (KDV hariç)' : undefined);
    return { ...made, style: f === 'purchase' || f === 'sale' || f === 'discount' ? ('number' as const) : made.style };
  });
  const body = table.rows.slice(header === null ? 0 : header + 1);
  // Sayının ve tarihin yazımı sütunun bütününden anlaşılır; kalan birkaç satırda bu bilgi kaybolmasın diye okunabilen değer yazılır.
  const context = columnContext(table, body, mapping, () => false);
  const value = (field: ImportField, row: TableRow, parsed: ParsedRow): PlainCell => {
    const cells = mapping[field]!.map((c) => row.cells[c]);
    if (field === 'barcode') return cells.map(code).filter(Boolean).join('; ');
    if (field === 'purchase' || field === 'sale' || field === 'discount') return parsed[field] === null ? (typeof cells[0] === 'string' ? unread(cells[0], LONE_SEPARATOR) : raw(cells[0])) : { value: parsed[field] / MICRO, style: 'number' };
    if (field === 'vat') return parsed.vat === null ? unread(cells[0], ANY_NUMBER) : { value: parsed.vat / 10_000, style: 'percent' };
    if (field === 'expiry') return parsed.expiry ? { day: parsed.expiry } : raw(cells[0]);
    if (field === 'stock' || field === 'minimum' || field === 'maximum') {
      const unit = parsed.unit ? unitOf(parsed.unit) : 'adet';
      const read = unit && readQuantity(cells[0], unit, context.styles[field] ?? 'unknown').value;
      return read === null ? (unit && typeof cells[0] === 'string' ? unread(cells[0], LONE_SEPARATOR) : raw(cells[0])) : { value: read / 1000, style: 'number' };
    }
    return raw(cells[0]);
  };
  const rows = body.filter((r) => rejected.has(r.line)).map((row): PlainCell[] => {
    const parsed = parseRow(row, context);
    return [
      ...fields.map((f) => value(f, row, parsed)),
      rejected.get(row.line)!.messages.filter((m) => m.level === 'error').map((m) => m.text).join(' '),
      { value: row.line, style: 'number' },
    ];
  });
  return toPlainXlsx('Aktarılmayan ürünler', [{
    title: 'Aktarılmayanlar',
    columns: [...columns, { label: 'Aktarılmama nedeni', width: 70, style: 'wrap' }, { label: 'Dosyadaki satır', width: 18, style: 'number' }], rows,
  }]);
}
