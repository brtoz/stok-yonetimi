import { checkDigitValid } from '@/lib/barcode';
import { formatDayShort, toDay, type Day } from '@/lib/dates';
import { AppError } from '@/lib/errors';
import { formatMoney, formatQty } from '@/lib/numbers';
import { runSteps, type Job, type Steps } from '@/lib/steps';
import { searchKey } from '@/lib/text';
import type { Table, TableRow } from '@/lib/xlsxRead';
import { UNITS, type Unit } from '@/services/domain';
import type { ProductInput } from '@/services/products';

import { headerKey, IMPORT_LABELS, isUpdateField, mappedFields, UPDATE_FIELDS, type ImportField, type Mapping, type UpdateField, type VatMode } from './fields';
import type { Layout } from './read';
import { cleanLine, cleanText, columnContext, parseRow, readQuantity, readText, scale, shownCell, unitKey, unitOf, type Issue, type IssueLevel, type ParsedRow } from './values';

export const MAX_PRODUCTS = 10_000;
/** Şablondaki örnek satırlar bu sözle başlar; dosyada kalırsa aktarılmaz. */
export const EXAMPLE_PREFIX = 'ÖRNEK SATIR';
export const EXAMPLE_ROW = 'Örnek satır';

/* ---------- Veritabanının plana giren hâli ---------- */

export interface CatalogProduct {
  id: number;
  name: string;
  description: string | null;
  brand: string | null;
  image_path: string | null;
  category_id: number | null;
  group_id: number | null;
  unit: Unit;
  purchase_price: number;
  sale_price: number;
  discount_price: number | null;
  vat_rate: number;
  minimum_stock: number;
  maximum_stock: number | null;
  location: string | null;
  track_expiry: number;
  expiry_alert_days: number | null;
  stock_quantity: number;
  is_active: number;
  /** Stok hareketi var; birimi değişmez */
  moved: number;
  /** İlki birincil */
  barcodes: string[];
}
export interface CatalogCategory { id: number; name: string; parent_id: number | null; is_active: number; icon: string; color: string }
export interface Catalog { products: CatalogProduct[]; categories: CatalogCategory[]; defaultVatRate: number }

/* ---------- Seçenekler ve sonuç ---------- */

export interface ImportOptions {
  /** new: kayıtlı ürünlere dokunulmaz */
  mode: 'new' | 'update';
  /** Kayıtlı ürünlerde değiştirilecek alanlar; yalnızca 'update' için */
  fields: UpdateField[];
  purchaseVat: VatMode;
  /** Satış ve indirimli fiyat */
  saleVat: VatMode;
  /** Tanınmayan birim yazımı (`unitKey`) -> uygulamadaki birim */
  units: Record<string, string>;
  /** Satış fiyatı olmayan yeni ürünler 0 fiyatla eklensin */
  allowMissingPrice: boolean;
  /** Aynı adlı ama barkodu farklı ürünler ayrı ürün sayılsın */
  allowSameName: boolean;
  /** Yeni ürünlerin stokunun yazılacağı şube; verilmezse etkin şube */
  branchId?: number;
  today?: Day;
}
export const DEFAULT_OPTIONS: ImportOptions = {
  mode: 'new', fields: ['purchase', 'sale', 'discount'], purchaseVat: 'included', saleVat: 'included', units: {}, allowMissingPrice: false, allowSameName: false,
};
/** Dosyada sütunu bulunan, güncellenebilir alanlar */
export const updatableFields = (mapping: Mapping): UpdateField[] => mappedFields(mapping).filter(isUpdateField);

/** Kayıtlı kategorinin kimliği ya da `PlannedCategory.key` */
export type CategoryRef = number | string | null;
export type ProductDraft = Omit<ProductInput, 'categoryId' | 'groupId'> & { category: CategoryRef; group: CategoryRef };
export interface PlannedCategory {
  key: string;
  name: string;
  /** null: kategori; dolu: bu kategorinin grubu */
  parent: CategoryRef;
  parentName: string | null;
  /** Kullanan ürün sayısı */
  count: number;
}
/** merged: aynı ürünün tekrarı, ilk satırıyla birleşti */
export type RowStatus = 'new' | 'update' | 'unchanged' | 'rejected' | 'merged';
/** Kullanıcının bir seçenekle çözebileceği engel */
export type Fix = 'missingPrice' | 'sameName';
export interface PlanMessage { level: IssueLevel; text: string; fix?: Fix }
export interface Change { field: UpdateField; label: string; from: string; to: string }
export interface PlanRow {
  /** Dosyadaki satır numarası */
  line: number;
  status: RowStatus;
  /** Dosyadaki ad, yoksa kayıtlı ad ya da barkod */
  name: string;
  barcode: string | null;
  /** Eşleşen ürün */
  productId: number | null;
  productName: string | null;
  isPassive: boolean;
  messages: PlanMessage[];
  /** status 'update': eski ve yeni değerler */
  changes: Change[];
  /** status 'unchanged' ve yalnızca yeniler ekleniyor: dosyada farklı olan alanlar */
  differs: UpdateField[];
  draft: ProductDraft | null;
}
export interface IgnoredRow { line: number; reason: string; text: string }
export interface UnknownUnit { key: string; text: string; count: number }
export interface PlanSummary { new: number; update: number; unchanged: number; rejected: number; merged: number; /** Kaydedilecek satırlardan uyarısı olanlar */ warned: number; withStock: number; /** Dokunulmayan kayıtlı ürünlerden dosyada farklı olanlar */ differing: number; /** Yalnızca satış fiyatı eksik olduğu için reddedilenler */ missingPrice: number; /** Adı başka barkodla geçtiği için reddedilenler */ sameName: number }
export interface ImportPlan {
  rows: PlanRow[];
  /** Ürün satırı sayılmayanlar: toplam, yinelenen başlık, örnek satır */
  ignored: IgnoredRow[];
  summary: PlanSummary;
  /** Oluşturulacak kategoriler ve gruplar; yalnızca kaydedilecek satırların kullandıkları */
  categories: PlannedCategory[];
  /** Kullanıcının karşılığını seçmesi gereken birimler */
  unknownUnits: UnknownUnit[];
  /** Güncellemede: dosyada farklı olan ama kullanıcının seçmediği alanlar */
  skipped: { field: UpdateField; count: number }[];
  /** Listenin bütününü ilgilendiren açıklamalar */
  notices: string[];
}
export type PlanFilter = 'all' | 'new' | 'update' | 'unchanged' | 'warned' | 'rejected';
const isWarned = (row: PlanRow) => (row.status === 'new' || row.status === 'update') && row.messages.some((m) => m.level === 'warning');
export const filterRows = (plan: ImportPlan, filter: PlanFilter): PlanRow[] =>
  filter === 'all' ? plan.rows : plan.rows.filter((r) => (filter === 'warned' ? isWarned(r) : r.status === filter || (filter === 'unchanged' && r.status === 'merged')));
export const hasChanges = (plan: ImportPlan): boolean => plan.summary.new + plan.summary.update > 0;

/* ---------- Plan ---------- */

const vatText = (rate: number) => `%${String(rate / 100).replace('.', ',')}`;
const TOTAL = /^((genel|ara|alt|sayfa|liste|grand|sub) ?)?(toplam|toplami|yekun)( |$)|^(grand |sub ?)?total$|^(toplam )?(kayit|urun|kalem|satir) (sayisi|adedi)( |$)/;
const unique = <T>(items: T[]) => [...new Set(items)];
const quoted = (names: string[]) => names.map((n) => `“${n}”`).join(', ');

/** Birbirine barkod, kayıtlı ürün ya da adla bağlı satırları toplar. */
class Groups {
  private parent: number[];
  constructor(size: number) { this.parent = Array.from({ length: size }, (_, i) => i); }
  root(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]];
    return i;
  }
  join(a: number, b: number): void {
    const [x, y] = [this.root(a), this.root(b)];
    if (x !== y) this.parent[Math.max(x, y)] = Math.min(x, y);
  }
}

class Catalogue {
  readonly byBarcode = new Map<string, CatalogProduct>();
  readonly byName = new Map<string, CatalogProduct[]>();
  private readonly categories = new Map<string, CatalogCategory>();
  private readonly categoryById = new Map<number, CatalogCategory>();
  readonly planned = new Map<string, PlannedCategory>();
  constructor({ products, categories }: Catalog) {
    for (const p of products) {
      for (const code of p.barcodes) this.byBarcode.set(code, p);
      const key = nameKey(p.name);
      const same = this.byName.get(key);
      if (same) same.push(p);
      else this.byName.set(key, [p]);
    }
    for (const c of categories) {
      this.categoryById.set(c.id, c);
      const key = categoryKey(c.parent_id, c.name);
      if (!this.categories.get(key)?.is_active) this.categories.set(key, c);
    }
  }
  /** Varsa kimliği, yoksa oluşturulacak kategorinin anahtarı */
  category(name: string, parent: CategoryRef = null): number | string {
    const key = categoryKey(parent, name);
    const found = typeof parent === 'string' ? undefined : this.categories.get(key);
    if (found) return found.id;
    if (!this.planned.has(key)) this.planned.set(key, { key, name, parent, parentName: parent === null ? null : this.name(parent), count: 0 });
    return key;
  }
  find(name: string, parent: CategoryRef): number | null {
    return typeof parent === 'string' ? null : this.categories.get(categoryKey(parent, name))?.id ?? null;
  }
  /** Yalnızca tek bir kategoride bulunan grup */
  lonelyGroup(name: string): CatalogCategory | null {
    const key = nameKey(name);
    const found = [...this.categoryById.values()].filter((c) => c.parent_id !== null && nameKey(c.name) === key);
    return found.length === 1 ? found[0] : null;
  }
  name(ref: CategoryRef): string | null {
    return ref === null ? null : typeof ref === 'number' ? this.categoryById.get(ref)?.name ?? null : this.planned.get(ref)?.name ?? null;
  }
  isPassive(ref: CategoryRef): boolean { return typeof ref === 'number' && !this.categoryById.get(ref)?.is_active; }
}
const nameKey = (text: string) => searchKey(text.normalize('NFC'));
/** Ayraç adda geçemez; “A/B” kategorisi ile A'nın B grubu karışmaz. */
const categoryKey = (parent: CategoryRef, name: string) => `${parent ?? ''}\n${nameKey(name)}`;

/** Aynı satırda yalnızca bunlar karşılaştırılır; yeni üründe hepsi. */
function sameFields(a: ParsedRow, b: ParsedRow, fields: ImportField[]): ImportField[] {
  const value = (r: ParsedRow, f: ImportField): unknown => {
    if (f === 'stock' || f === 'minimum' || f === 'maximum') return readText(r.quantities[f]);
    if (f === 'barcode') return null;
    if (f === 'unit') return unitOf(r.unit) ?? unitKey(r.unit);
    const raw = r[f];
    return f === 'name' || f === 'category' || f === 'group' || f === 'brand' ? nameKey(raw as string) : raw;
  };
  return fields.filter((f) => value(a, f) !== value(b, f));
}

export const buildPlan = (table: Table, layout: Layout, options: ImportOptions, catalog: Catalog, job?: Job): Promise<ImportPlan> =>
  runSteps(planSteps(table, layout, options, catalog), job);

export function* planSteps(table: Table, { header, mapping }: Layout, options: ImportOptions, catalog: Catalog): Steps<ImportPlan> {
  const today = options.today ?? toDay();
  const fields = mappedFields(mapping);
  const body = table.rows.slice(header === null ? 0 : header + 1);
  if (body.length > MAX_PRODUCTS) throw new AppError(`Listede ${body.length} satır var. Bir seferde en çok ${MAX_PRODUCTS} satır aktarılabilir, dosyayı bölün.`);
  const db = new Catalogue(catalog);
  const context = columnContext(table, body, mapping, (code) => db.byBarcode.has(code));
  const updating = options.mode === 'update';
  const chosen = UPDATE_FIELDS.filter((f) => options.fields.includes(f) && fields.includes(f));

  /* Okuma */
  const ignored: IgnoredRow[] = [];
  const parsed: ParsedRow[] = [];
  const headerCells = header === null ? null : table.rows[header].cells;
  const columns = Object.values(mapping).flat();
  for (const [index, row] of body.entries()) {
    if (index % 50 === 49) yield (index / body.length) * 0.5;
    const reason = ignoreReason(row, columns, headerCells, mapping);
    if (reason === '') continue;
    if (reason) ignored.push({ line: row.line, reason, text: row.cells.map((_, c) => shownCell(row, c)).filter(Boolean).join(' · ').slice(0, 120) });
    else parsed.push(parseRow(row, context));
  }

  /* Eşleştirme */
  const count = parsed.length;
  const groups = new Groups(count);
  /** Barkodu okunamayan satırın hangi ürün olduğu bilinemez; ada bakılarak da eşleştirilmez. */
  const broken = parsed.map((r) => r.issues.some((i) => i.field === 'barcode' && i.level === 'error'));
  const owners = parsed.map((r) => unique(r.barcodes.flatMap((b) => db.byBarcode.get(b) ?? [])));
  const named = parsed.map((r) => (r.name ? db.byName.get(nameKey(r.name)) ?? [] : []));
  /** Kayıtlı ürün; barkodu hiçbir yerde olmayan satırda ad eşleşmesi */
  const match = parsed.map((r, i): CatalogProduct | null => {
    if (broken[i]) return null;
    if (owners[i].length) return owners[i].length === 1 ? owners[i][0] : null;
    const [only] = named[i];
    return named[i].length === 1 && (!r.barcodes.length || !only.barcodes.length) ? only : null;
  });
  const firstBy = new Map<string, number>();
  const link = (key: string, i: number) => {
    const first = firstBy.get(key);
    if (first === undefined) firstBy.set(key, i);
    else groups.join(first, i);
  };
  const namesakes = new Map<string, number[]>();
  for (let i = 0; i < count; i++) {
    if (broken[i]) continue;
    for (const code of parsed[i].barcodes) link(`b:${code}`, i);
    if (match[i]) link(`p:${match[i]!.id}`, i);
    if (parsed[i].name) {
      const key = nameKey(parsed[i].name);
      const same = namesakes.get(key);
      if (same) same.push(i);
      else namesakes.set(key, [i]);
    }
  }
  for (const same of namesakes.values()) {
    if (same.length < 2) continue;
    const loose = same.filter((i) => !match[i] && !parsed[i].barcodes.length);
    if (loose.length) for (const other of same) groups.join(loose[0], other);
    if (!options.allowSameName) {
      const fresh = same.filter((i) => !match[i] && !owners[i].length && parsed[i].barcodes.length);
      for (const i of fresh.slice(1)) groups.join(fresh[0], i);
    }
  }
  const members = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const root = groups.root(i);
    const list = members.get(root);
    if (list) list.push(i);
    else members.set(root, [i]);
  }
  yield 0.55;

  /* Değerlendirme */
  const rows = new Array<PlanRow>(count);
  const units = new Map<string, UnknownUnit>();
  const skipped = new Map<UpdateField, number>();
  const evaluate = { db, options, catalog, context, fields, today, units };
  let done = 0;
  for (const list of members.values()) {
    if (++done % 50 === 0) yield 0.55 + (done / members.size) * 0.45;
    const base = (i: number): PlanRow => {
      const product = match[i];
      return {
        line: parsed[i].line, status: 'rejected', name: parsed[i].name || product?.name || parsed[i].barcodes[0] || '', barcode: parsed[i].barcodes[0] ?? product?.barcodes[0] ?? null,
        productId: product?.id ?? null, productName: product?.name ?? null, isPassive: !!product && !product.is_active, messages: [], changes: [], differs: [], draft: null,
      };
    };
    const reject = (i: number, ...reasons: Reason[]) => {
      const out = new Messages();
      out.take(parsed[i].issues, (x) => x.level === 'error' && x.field === 'barcode');
      for (const { text, fix } of reasons) out.add('error', text, fix);
      rows[i] = { ...base(i), messages: out.list };
    };
    const single = (i: number) => {
      const error = matchError(parsed[i], owners[i], named[i], match[i], db, options);
      if (error.length) reject(i, ...error);
      else if (!match[i]) rows[i] = evaluateNew(base(i), parsed[i], evaluate);
      else {
        rows[i] = evaluateExisting(base(i), parsed[i], match[i]!, updating ? chosen : null, evaluate);
        if (!updating || rows[i].status === 'rejected') return;
        for (const f of evaluateExisting(base(i), parsed[i], match[i]!, null, evaluate).differs) if (!chosen.includes(f)) skipped.set(f, (skipped.get(f) ?? 0) + 1);
      }
    };
    if (list.length === 1 || (!updating && list.every((i) => match[i]))) {
      list.forEach(single);
      continue;
    }

    const products = unique(list.flatMap((i) => match[i] ?? []));
    const others = (i: number) => `${list.filter((k) => k !== i).slice(0, 5).map((k) => parsed[k].line).join(', ')}. satır${list.length > 2 ? 'lar' : ''}`;
    if (!updating && products.length) {
      // Kayıtlı ürünlere zaten dokunulmuyor; yalnızca onlara karışan satır dışarıda kalır.
      for (const i of list) {
        if (match[i]) single(i);
        else {
          const error = matchError(parsed[i], owners[i], named[i], null, db, options);
          reject(i, ...(error.length ? error : [{ text: `Aynı barkod ya da ad ${others(i)}da kayıtlı bir ürün için kullanılmış. Dosyada tek satır bırakın.` }]));
        }
      }
      continue;
    }
    const bad = list.filter((i) => matchError(parsed[i], owners[i], named[i], match[i], db, options).length);
    if (bad.length || products.length > 1) {
      for (const i of list) {
        const error = matchError(parsed[i], owners[i], named[i], match[i], db, options);
        reject(i, ...(error.length ? error : [{ text: `Aynı barkod ya da ad ${others(i)}da da var ve o satırda sorun var. Birlikte düzeltin.` }]));
      }
      continue;
    }
    const product = products[0] as CatalogProduct | undefined;
    // Ortak barkodu olmayan, yalnızca adı aynı satırlar
    const codes = new Groups(list.length);
    list.forEach((a, x) => list.forEach((b, y) => { if (y > x && list.length <= 50 && parsed[a].barcodes.some((c) => parsed[b].barcodes.includes(c))) codes.join(x, y); }));
    const separate = new Set(list.flatMap((i, x) => (parsed[i].barcodes.length ? [codes.root(x)] : []))).size > 1;
    if (!product && separate) {
      for (const i of list) reject(i, { text: `Aynı ad ${others(i)}da başka barkodla var. Aynı ürünse barkodları tek hücrede yazın, farklı ürünse adlarını ayırın.`, fix: 'sameName' });
      continue;
    }
    const compared: ImportField[] = product ? chosen : fields;
    const difference = unique(list.slice(1).flatMap((i) => sameFields(parsed[list[0]], parsed[i], compared)));
    if (difference.length || list.length > 50) {
      const what = difference.slice(0, 4).map((f) => IMPORT_LABELS[f].toLocaleLowerCase('tr')).join(', ') || 'çok sayıda tekrar';
      for (const i of list) reject(i, { text: `Aynı ürün ${others(i)}da farklı bilgilerle var (${what}). Dosyada tek satır bırakın.` });
      continue;
    }
    const [lead, ...rest] = list;
    parsed[lead] = { ...parsed[lead], barcodes: unique(list.flatMap((i) => parsed[i].barcodes)) };
    match[lead] = product ?? null;
    single(lead);
    for (const i of rest) {
      rows[i] = rows[lead].status === 'rejected'
        ? { ...base(i), messages: rows[lead].messages }
        : { ...base(i), status: 'merged', messages: [{ level: 'info', text: `${parsed[lead].line}. satırla aynı, bir kez işlendi.` }] };
    }
  }

  /* Özet */
  const categories = new Map<string, PlannedCategory>();
  const tally = (ref: CategoryRef) => {
    if (typeof ref !== 'string') return;
    const planned = db.planned.get(ref)!;
    const entry = categories.get(ref) ?? { ...planned, count: 0 };
    categories.set(ref, { ...entry, count: entry.count + 1 });
  };
  const summary: PlanSummary = { new: 0, update: 0, unchanged: 0, rejected: 0, merged: 0, warned: 0, withStock: 0, differing: 0, missingPrice: 0, sameName: 0 };
  for (const row of rows) {
    summary[row.status]++;
    if (isWarned(row)) summary.warned++;
    if (row.status === 'rejected') {
      const errors = row.messages.filter((m) => m.level === 'error');
      if (errors.every((m) => m.fix === 'missingPrice')) summary.missingPrice++;
      if (errors.some((m) => m.fix === 'sameName')) summary.sameName++;
    }
    if (row.differs.length) summary.differing++;
    if (row.status === 'new' && row.draft?.initialStock) summary.withStock++;
    if (row.status === 'new' || row.status === 'update') {
      tally(row.draft!.category);
      tally(row.draft!.group);
    }
  }
  return {
    rows, ignored, summary, skipped: UPDATE_FIELDS.flatMap((field) => (skipped.has(field) ? [{ field, count: skipped.get(field)! }] : [])), unknownUnits: [...units.values()].sort((a, b) => b.count - a.count),
    categories: [...categories.values()].sort((a, b) => Number(a.parent !== null) - Number(b.parent !== null) || (nameKey(a.name) < nameKey(b.name) ? -1 : 1)),
    notices: notices(rows, parsed, evaluate, updating),
  };
}

/** null: ürün satırı; '': sessizce atlanır; dolu: atlanma nedeni */
function ignoreReason(row: TableRow, columns: number[], header: Table['rows'][number]['cells'] | null, mapping: Mapping): string | null {
  const keys = row.cells.map(headerKey);
  const nameAt = mapping.name?.[0];
  const name = nameAt === undefined ? '' : keys[nameAt] ?? '';
  const hasBarcode = (mapping.barcode ?? []).some((c) => /\d{6}/.test(readText(row.cells[c])));
  const first = keys.find(Boolean) ?? '';
  if (!hasBarcode && (TOTAL.test(name) || (!name && TOTAL.test(first)))) return 'Toplam satırı';
  const filled = columns.filter((c) => readText(row.cells[c]) || row.uncalculated?.includes(c));
  if (!filled.length) return row.cells.some((c) => readText(c)) ? 'Seçilen sütunlar boş' : '';
  if (header && filled.every((c) => keys[c] && keys[c] === headerKey(header[c]))) return 'Yinelenen başlık';
  if (name.startsWith(headerKey(EXAMPLE_PREFIX))) return EXAMPLE_ROW;
  return null;
}

interface Reason { text: string; fix?: Fix }
/** Hangi ürün olduğu güvenle bilinemeyen satırın nedeni */
function matchError(row: ParsedRow, owners: CatalogProduct[], named: CatalogProduct[], match: CatalogProduct | null, db: Catalogue, options: ImportOptions): Reason[] {
  const broken = row.issues.filter((i) => i.field === 'barcode' && i.level === 'error').map((i) => ({ text: i.text }));
  if (broken.length) return broken;
  if (owners.length > 1) return [{ text: `Satırdaki barkodlar uygulamada farklı ürünlerde kayıtlı: ${quoted(owners.map((p) => p.name))}.` }];
  if (match) return [];
  for (const code of row.barcodes) {
    const padded = /^\d{6,11}$/.test(code) ? [8, 12].filter((n) => n > code.length).map((n) => code.padStart(n, '0')).find((c) => db.byBarcode.has(c)) : undefined;
    if (padded) return [{ text: `Barkodun başındaki sıfır düşmüş görünüyor: ${padded} barkodu “${db.byBarcode.get(padded)!.name}” ürününde kayıtlı. Dosyada düzeltin.` }];
  }
  if (!named.length) return [];
  if (!row.barcodes.length) return [{ text: `Uygulamada bu adda ${named.length} ürün var, hangisi olduğu belli değil. Satıra barkod ekleyin.` }];
  if (options.allowSameName) return [];
  return [{ text: `“${named[0].name}” uygulamada başka barkodla kayıtlı (${named[0].barcodes[0] ?? 'barkodsuz'}). Aynı ürünse barkodu üründe ekleyin, farklı ürünse adını ayırın.`, fix: 'sameName' }];
}

interface Evaluation { db: Catalogue; options: ImportOptions; catalog: Catalog; context: ReturnType<typeof columnContext>; fields: ImportField[]; today: Day; units: Map<string, UnknownUnit> }

/** Dosyadaki tutar -> KDV dahil kuruş */
function price(micro: number, vat: VatMode, rate: number): { value: number; exact: boolean } {
  return vat === 'included' ? scale(micro, 100) : { value: scale((micro * (10_000 + rate)) / 10_000, 100).value, exact: true };
}

class Messages {
  readonly list: PlanRow['messages'] = [];
  add(level: IssueLevel, text: string, fix?: Fix): void {
    if (!this.list.some((m) => m.text === text)) this.list.push(fix ? { level, text, fix } : { level, text });
  }
  take(issues: Issue[], wanted: (issue: Issue) => boolean): void { for (const i of issues) if (wanted(i)) this.add(i.level, i.text); }
  get failed(): boolean { return this.list.some((m) => m.level === 'error'); }
  /** Önce engelleyen, sonra uyaran */
  sorted(): PlanRow['messages'] {
    const order: IssueLevel[] = ['error', 'warning', 'info'];
    return [...this.list].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  }
}

function resolveUnit(text: string, { options, units }: Evaluation): Unit | 'unknown' | null {
  if (!text) return null;
  const known = unitOf(text);
  if (known) return known;
  const key = unitKey(text);
  const entry = units.get(key) ?? { key, text, count: 0 };
  units.set(key, { ...entry, count: entry.count + 1 });
  const chosen = options.units[key];
  return UNITS.some((u) => u.value === chosen) ? (chosen as Unit) : 'unknown';
}
const quantity = (row: ParsedRow, field: 'stock' | 'minimum' | 'maximum', unit: Unit, { context }: Evaluation, out: Messages): number | null => {
  const read = readQuantity(row.quantities[field], unit, context.styles[field] ?? 'unknown');
  for (const i of read.issues) out.add(i.level, `${IMPORT_LABELS[field]}: ${i.text}.`);
  return read.value;
};

function evaluateNew(base: PlanRow, row: ParsedRow, e: Evaluation): PlanRow {
  const { db, options, catalog, today } = e;
  const out = new Messages();
  out.take(row.issues, () => true);
  if (!row.name) out.add('error', 'Ürün adı boş.');

  let unit = resolveUnit(row.unit, e);
  if (unit === 'unknown') {
    out.add('error', `“${row.unit}” birimi tanınmadı. Karşılığını seçin.`);
    unit = null;
  }
  const measure = unit ?? 'adet';
  const rate = row.vat ?? catalog.defaultVatRate;
  const money = (field: 'purchase' | 'sale' | 'discount'): number | null => {
    const micro = row[field];
    if (micro === null) return null;
    const { value, exact } = price(micro, field === 'purchase' ? options.purchaseVat : options.saleVat, rate);
    if (!exact) out.add('info', `${IMPORT_LABELS[field]} kuruşa yuvarlandı: ${formatMoney(value)}.`);
    return value;
  };
  const purchase = money('purchase') ?? 0;
  const sale = money('sale') ?? 0;
  let discount = money('discount') || null;
  const unread = (field: ImportField) => row.issues.some((i) => i.field === field && i.level === 'error');
  if (!sale && !unread('sale')) {
    if (options.allowMissingPrice) out.add('warning', 'Satış fiyatı yok, 0 olarak eklenecek.');
    else out.add('error', 'Satış fiyatı yok.', 'missingPrice');
  }
  if (discount !== null && sale > 0 && discount >= sale) {
    if (discount > sale) out.add('error', `İndirimli fiyat (${formatMoney(discount)}) satış fiyatından yüksek.`);
    else out.add('info', 'İndirimli fiyat satış fiyatıyla aynı, indirim yazılmadı.');
    discount = null;
  } else if (!sale) discount = null;
  const excluded = (row.purchase && options.purchaseVat === 'excluded') || ((row.sale || row.discount) && options.saleVat === 'excluded');
  if (row.vat === null && excluded && !unread('vat')) out.add('info', `KDV oranı yazmıyor, fiyat varsayılan ${vatText(rate)} ile KDV dahil fiyata çevrildi.`);

  // Birim bilinmeden miktar okunamaz; asıl eksik olan birim zaten yazıldı.
  const known = !(row.unit && !unit);
  let stock = known ? quantity(row, 'stock', measure, e, out) ?? 0 : 0;
  if (stock < 0) {
    out.add('warning', `Stok eksi (${formatQty(stock, measure)}), 0 olarak eklenecek.`);
    stock = 0;
  }
  const minimum = known ? quantity(row, 'minimum', measure, e, out) ?? 0 : 0;
  const maximum = (known && quantity(row, 'maximum', measure, e, out)) || null;
  if (minimum < 0 || (maximum ?? 0) < 0) out.add('error', 'Minimum ve maksimum stok eksi olamaz.');
  else if (maximum !== null && maximum < minimum) out.add('error', 'Maksimum stok, minimum stoktan küçük.');
  if (stock > 0 && !purchase && !unread('purchase')) out.add('warning', 'Alış fiyatı yok, stokun maliyeti 0 sayılacak.');
  if (row.expiry && stock > 0 && row.expiry < today) out.add('warning', `Son kullanma tarihi geçmiş (${formatDayShort(row.expiry)}).`);
  if ((row.expiry || row.batch) && !stock) out.add('info', 'Stok olmadığı için son kullanma tarihi ve parti no yazılmayacak.');
  barcodeWarnings(row.barcodes, out);

  let category: CategoryRef = null;
  let group: CategoryRef = null;
  // Aktarılmayacak satır için kategori açılmaz.
  if (!out.failed) {
    if (row.category) category = db.category(row.category);
    if (row.group && category === null) {
      const found = db.lonelyGroup(row.group);
      if (found) [category, group] = [found.parent_id, found.id];
      else out.add('warning', `Kategori boş olduğu için “${row.group}” grubu yazılmayacak.`);
    } else if (row.group) group = db.category(row.group, category);
    if (db.isPassive(category) || db.isPassive(group)) out.add('info', 'Kategorisi pasif, pasif kalacak.');
  }
  const draft: ProductDraft = {
    name: row.name, barcodes: row.barcodes, description: row.description || null, brand: row.brand || null, imagePath: null, category, group, unit: measure,
    purchasePrice: purchase, salePrice: sale, discountPrice: discount, vatRate: rate, minimumStock: minimum, maximumStock: maximum, location: row.location || null,
    trackExpiry: !!row.expiry, expiryAlertDays: null, initialStock: stock, initialExpiry: stock ? row.expiry : null, initialBatchNumber: stock ? row.batch || null : null,
  };
  return { ...base, status: out.failed ? 'rejected' : 'new', messages: out.sorted(), draft: out.failed ? null : draft };
}

function barcodeWarnings(codes: string[], out: Messages): void {
  for (const code of codes) {
    const padded = code.length === 7 || code.length === 11 ? `0${code}` : '';
    if (/^\d+$/.test(code) && padded && checkDigitValid(padded)) out.add('warning', `Barkodun başındaki sıfır düşmüş olabilir: ${code}, doğrusu ${padded} gibi görünüyor. Ürünün üstündekiyle karşılaştırın.`);
    else if (code.length >= 12 && checkDigitValid(code) === false) out.add('warning', `${code} barkodunun son hanesi tutmuyor, eksik ya da hatalı yazılmış olabilir.`);
  }
}

const PER_UNIT: UpdateField[] = ['purchase', 'sale', 'discount', 'minimum', 'maximum'];
/** `chosen` null: yalnızca yeniler ekleniyor; ürün değişmez, farklı alanlar bildirilir. */
function evaluateExisting(base: PlanRow, row: ParsedRow, p: CatalogProduct, chosen: UpdateField[] | null, e: Evaluation): PlanRow {
  const { db, options } = e;
  const wanted = chosen ?? UPDATE_FIELDS.filter((f) => e.fields.includes(f));
  const has = (field: UpdateField) => wanted.includes(field);
  const out = new Messages();
  const changes: Change[] = [];
  const change = (field: UpdateField, from: string | null, to: string | null) => {
    changes.push({ field, label: IMPORT_LABELS[field], from: from || 'yok', to: to || 'yok' });
  };
  out.take(row.issues, (i) => i.level === 'error' && has(i.field as UpdateField));
  const draft: ProductDraft = {
    name: p.name, barcodes: p.barcodes, description: p.description, brand: p.brand, imagePath: p.image_path, category: p.category_id, group: p.group_id, unit: p.unit,
    purchasePrice: p.purchase_price, salePrice: p.sale_price, discountPrice: p.discount_price, vatRate: p.vat_rate, minimumStock: p.minimum_stock, maximumStock: p.maximum_stock,
    location: p.location, trackExpiry: !!p.track_expiry, expiryAlertDays: p.expiry_alert_days,
  };

  if (has('name') && row.name && row.name !== cleanLine(p.name)) { change('name', p.name, row.name); draft.name = row.name; }
  const texts = [['brand', 'brand', cleanLine], ['location', 'location', cleanLine], ['description', 'description', cleanText]] as const;
  for (const [field, key, clean] of texts) {
    if (has(field) && row[field] && row[field] !== clean(p[key] ?? '')) { change(field, p[key], row[field]); draft[key] = row[field]; }
  }
  const added = row.barcodes.filter((b) => !p.barcodes.includes(b));
  if (added.length) {
    if (has('barcode')) {
      change('barcode', p.barcodes.join(', '), [...p.barcodes, ...added].join(', '));
      draft.barcodes = [...p.barcodes, ...added];
      barcodeWarnings(added, out);
      if (!p.barcodes.length && p.name) out.add('warning', 'Barkodu olmayan aynı adlı ürünle eşleşti, barkod ona eklenecek.');
    } else if (chosen) out.add('info', `Dosyadaki ${added.join(', ')} barkodu eklenmeyecek, “Barkod” alanı seçili değil.`);
  }

  if (has('category') && row.category) {
    const ref = db.find(row.category, null) ?? (chosen ? db.category(row.category) : 'new');
    if (ref !== p.category_id) {
      change('category', db.name(p.category_id), row.category);
      draft.category = ref;
      // Grup kategoriye bağlıdır; yeni kategoride aynı adlısı yoksa taşınamaz.
      const old = db.name(p.group_id);
      draft.group = old === null ? null : db.find(old, ref);
      if (old !== null && !(has('group') && row.group)) {
        if (draft.group === null) out.add('warning', `“${old}” grubu yeni kategoride yok, ürünün grubu boş kalacak.`);
      }
    }
  }
  if (has('group') && row.group) {
    const current = db.name(draft.category);
    if (draft.category === null) out.add('warning', `Ürünün kategorisi olmadığı için “${row.group}” grubu yazılmayacak.`);
    else if (row.category && !has('category') && current !== null && nameKey(row.category) !== nameKey(current)) {
      out.add('warning', `Dosyadaki kategori farklı olduğu için “${row.group}” grubu yazılmayacak.`);
    } else {
      const ref = db.find(row.group, draft.category) ?? (chosen ? db.category(row.group, draft.category) : 'new');
      if (ref !== p.group_id && nameKey(row.group) !== nameKey(db.name(p.group_id) ?? '')) change('group', db.name(p.group_id), row.group);
      draft.group = ref;
    }
  }

  if (has('unit') && row.unit) {
    const unit = chosen ? resolveUnit(row.unit, e) : unitOf(row.unit);
    if (unit === 'unknown') out.add('error', `“${row.unit}” birimi tanınmadı. Karşılığını seçin.`);
    else if (unit && unit !== p.unit) {
      if (p.moved) out.add('warning', `Birim değişmeyecek: ürünün stok hareketi var (${p.unit}).`);
      else { change('unit', p.unit, unit); draft.unit = unit; }
    }
  }
  if (has('vat') && row.vat !== null && row.vat !== p.vat_rate) { change('vat', vatText(p.vat_rate), vatText(row.vat)); draft.vatRate = row.vat; }

  const rate = row.vat ?? p.vat_rate;
  const prices = [['purchase', 'purchasePrice', options.purchaseVat], ['sale', 'salePrice', options.saleVat], ['discount', 'discountPrice', options.saleVat]] as const;
  for (const [field, key, vat] of prices) {
    const micro = row[field];
    if (!has(field) || micro === null) continue;
    const { value, exact } = price(micro, vat, rate);
    const before = draft[key] ?? null;
    if (value === before) continue;
    if (value === 0) {
      // Programlar girilmemiş fiyatı 0 yazar; kayıtlı fiyat bununla silinmez.
      if (before !== null) out.add(field === 'discount' ? 'info' : 'warning', `${IMPORT_LABELS[field]} dosyada 0, kayıtlı fiyat korunacak.`);
      continue;
    }
    if (field === 'discount' && value === draft.salePrice) {
      out.add('info', 'İndirimli fiyat satış fiyatıyla aynı, indirim yazılmadı.');
      continue;
    }
    if (!exact) out.add('info', `${IMPORT_LABELS[field]} kuruşa yuvarlandı: ${formatMoney(value)}.`);
    if (vat === 'excluded') out.take(row.issues, (i) => i.field === 'vat' && i.level === 'error');
    if (vat === 'excluded' && row.vat === null) out.add('info', `KDV oranı yazmıyor, fiyat ürünün ${vatText(rate)} oranıyla KDV dahil fiyata çevrildi.`);
    change(field, before === null ? null : formatMoney(before), formatMoney(value));
    draft[key] = value;
  }
  if (changes.some((c) => c.field === 'sale' || c.field === 'discount') && draft.discountPrice != null && draft.discountPrice >= draft.salePrice) {
    out.add('error', `İndirimli fiyat (${formatMoney(draft.discountPrice)}) satış fiyatından (${formatMoney(draft.salePrice)}) düşük olmalı.`);
  }
  for (const [field, key] of [['minimum', 'minimumStock'], ['maximum', 'maximumStock']] as const) {
    if (!has(field)) continue;
    const notes = new Messages();
    const value = quantity(row, field, draft.unit, e, notes);
    if (value !== null && value === (draft[key] ?? 0)) continue;
    for (const m of notes.list) out.add(m.level, m.text);
    if (value === null) continue;
    if (value < 0) { out.add('error', `${IMPORT_LABELS[field]} eksi olamaz.`); continue; }
    if (field === 'maximum' && value === 0) continue;
    change(field, draft[key] == null ? null : formatQty(draft[key]!, draft.unit), formatQty(value, draft.unit));
    draft[key] = value;
  }
  if (changes.some((c) => c.field === 'minimum' || c.field === 'maximum') && draft.maximumStock != null && draft.maximumStock < draft.minimumStock) {
    out.add('error', 'Maksimum stok, minimum stoktan küçük olur.');
  }

  const fileUnit = unitOf(row.unit) ?? options.units[unitKey(row.unit)];
  if (row.unit && fileUnit && fileUnit !== draft.unit && changes.some((c) => PER_UNIT.includes(c.field))) {
    out.add('warning', `Dosyada birim ${fileUnit}, uygulamada ${draft.unit}. Dosyadaki fiyat ve miktarlar ${draft.unit} için yazılacak.`);
  }

  if (!chosen) {
    return { ...base, status: 'unchanged', differs: unique(changes.map((c) => c.field)), messages: [{ level: 'info', text: base.isPassive ? 'Zaten kayıtlı, pasif ürün. Pasif kalacak.' : 'Zaten kayıtlı.' }] };
  }
  out.take(row.issues, (i) => i.level !== 'error' && changes.some((c) => c.field === i.field));
  if (out.failed) return { ...base, messages: out.sorted() };
  if (base.isPassive) out.add(changes.length ? 'warning' : 'info', 'Ürün pasif, pasif kalacak.');
  return changes.length ? { ...base, status: 'update', changes, draft, messages: out.sorted() } : { ...base, status: 'unchanged', messages: out.sorted() };
}

function notices(rows: PlanRow[], parsed: ParsedRow[], { catalog, fields, options }: Evaluation, updating: boolean): string[] {
  const list: string[] = [];
  const added = rows.flatMap((r, i) => (r.status === 'new' ? [parsed[i]] : []));
  const existing = rows.filter((r) => r.productId !== null && r.status !== 'rejected').length;
  const noVat = added.filter((r) => r.vat === null).length;
  if (noVat) list.push(`${noVat} yeni üründe KDV oranı yok, varsayılan ${vatText(catalog.defaultVatRate)} kullanılacak.`);
  if (added.length && !fields.includes('unit')) list.push('Dosyada birim sütunu seçilmedi, yeni ürünler “adet” olarak eklenecek.');
  if (existing && fields.includes('stock')) list.push('Kayıtlı ürünlerin stoku aktarımla değişmez. Stoku düzeltmek için stok sayımı yapın.');
  const passive = rows.filter((r) => r.isPassive && r.status !== 'rejected').length;
  if (passive) list.push(`${passive} ürün uygulamada pasif. ${updating ? 'Bilgileri güncellense de' : 'Aktarımdan sonra da'} pasif kalacak.`);
  if (updating && !options.fields.length && existing) list.push('Güncellenecek alan seçilmedi, kayıtlı ürünler değişmeyecek.');
  return list;
}
