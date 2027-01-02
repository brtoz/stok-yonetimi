import { searchKey } from '@/lib/text';
import type { Cell } from '@/lib/xlsxRead';

export const IMPORT_FIELDS = [
  'name', 'barcode', 'category', 'group', 'brand', 'unit', 'purchase', 'sale', 'discount', 'vat',
  'stock', 'minimum', 'maximum', 'location', 'description', 'expiry', 'batch',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];
/** Dışa aktarılan listede ve şablonda da bu başlıklar yazılır. */
export const IMPORT_LABELS: Record<ImportField, string> = {
  name: 'Ürün adı', barcode: 'Barkod', category: 'Kategori', group: 'Ürün grubu', brand: 'Marka', unit: 'Birim',
  purchase: 'Alış fiyatı', sale: 'Satış fiyatı', discount: 'İndirimli fiyat', vat: 'KDV oranı', stock: 'Stok miktarı',
  minimum: 'Minimum stok', maximum: 'Maksimum stok', location: 'Raf / konum', description: 'Açıklama',
  expiry: 'Son kullanma tarihi', batch: 'Parti no',
};
/** Kayıtlı ürünlerde değiştirilebilen alanlar. Stok, SKT ve parti yalnızca yeni üründe kullanılır. */
export const UPDATE_FIELDS = [
  'name', 'barcode', 'category', 'group', 'brand', 'unit', 'purchase', 'sale', 'discount', 'vat', 'minimum', 'maximum', 'location', 'description',
] as const satisfies readonly ImportField[];
export type UpdateField = (typeof UPDATE_FIELDS)[number];
export const isUpdateField = (field: ImportField): field is UpdateField => (UPDATE_FIELDS as readonly ImportField[]).includes(field);

/** Alan -> sütunlar. Yalnızca barkodun birden çok sütunu olabilir; bir sütun tek alanda kullanılır. */
export type Mapping = Partial<Record<ImportField, number[]>>;
export const columnOf = (mapping: Mapping, field: ImportField): number | undefined => mapping[field]?.[0];

/** Alana sütun verir (null: kaldırır); sütun başka alandaysa oradan alınır. */
export function assignColumn(mapping: Mapping, field: ImportField, column: number | null): Mapping {
  return assignColumns(mapping, field, column === null ? [] : [column]);
}
export function assignColumns(mapping: Mapping, field: ImportField, columns: number[]): Mapping {
  const wanted = field === 'barcode' ? [...new Set(columns)] : columns.slice(0, 1);
  const next: Mapping = {};
  for (const f of IMPORT_FIELDS) {
    const rest = f === field ? wanted : (mapping[f] ?? []).filter((c) => !wanted.includes(c));
    if (rest.length) next[f] = rest;
  }
  return next;
}
/** Önizlemeye geçmeyi engelleyen eksik; yoksa null. */
export const mappingProblem = (mapping: Mapping): string | null => (mapping.name?.length ? null : 'Ürün adının bulunduğu sütunu seçin.');

/* ---------- Başlık tanıma ---------- */

/** "K.D.V. Dahil Satış Fiyatı (₺)" -> "kdv dahil satis fiyati" */
export function headerKey(cell: Cell | undefined): string {
  if (typeof cell !== 'string') return '';
  return searchKey(cell.replace(/\u00a0/g, ' ').normalize('NFC')).replace(/[^a-z0-9]+/g, ' ').replace(/\bk d v\b/g, 'kdv').replace(/\bs k t\b/g, 'skt').replace(/\b(tl|try)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
export type VatMode = 'included' | 'excluded';
const INCLUDED = /\bkdv ?(dahil|li|d)\b/;
const EXCLUDED = /\bkdv ?(haric|siz|h)\b/;
export const headerVat = (cell: Cell | undefined): VatMode | null =>
  EXCLUDED.test(headerKey(cell)) ? 'excluded' : INCLUDED.test(headerKey(cell)) ? 'included' : null;
const matchKey = (cell: Cell | undefined) => headerKey(cell).replace(INCLUDED, ' ').replace(EXCLUDED, ' ').replace(/\s+/g, ' ').trim();

/** Öncelik sırasıyla; aynı sıradaki kalıplar bütün alanlar için denenmeden sonrakine geçilmez. */
const PATTERNS: Record<ImportField, RegExp[]> = {
  name: [
    /^(urun|stok|mal|malzeme|stok karti|urun hizmet|mal hizmet) ?(adi|ismi|ad|isim|tanimi)$/, /^(adi|ismi|ad|isim|urun|urunler|malin cinsi|cinsi|mal cinsi|product name|product|name|title)$/,
    /^(?!.*(grup|grub|kategori|marka|birim|reyon|uretici|kod)).*(urun|stok|mal|malzeme).* (adi|ismi|tanimi)\b/,
  ],
  barcode: [/^((urun|stok|ana|birinci) )?barkod(u)?( no| numarasi| kodu)?( ?\d+)?$/, /^(barcode|ean|gtin|upc)( code| no| kodu)?( ?\d+)?$/, /^(?!.*(tip|tur|adet|miktar|sayi|resim|durum|birim|fiyat)).*(barkod|barcode)/],
  category: [/^(ana |urun |stok )?kategori(si)?( adi| ismi)?( 1)?$/, /^(ana grup|ana grubu|ana urun grubu|reyon|reyonu|departman|departmani|bolum|bolumu|category|main category)( adi| ismi)?$/],
  group: [/^(urun |stok |mal )?(grup|grubu)( adi| ismi)?( 1)?$/, /^(alt|ara) (kategori|kategorisi|grup|grubu|urun grubu)( adi| ismi)?( 1)?$/, /^(sub ?category|group)$/],
  brand: [/^(urun )?marka(si)?( adi| ismi)?$/, /^brand( name)?$/, /^uretici( firma)?( adi)?$/],
  unit: [/^(ana |olcu |stok |satis |urun |miktar |temel )?birim(i)?( adi| cinsi)?( ?1)?$/, /^(br|unit|olcu)$/],
  purchase: [/^(son |net |birim )?(alis|gelis)( birim)? (fiyat|fiyati)( ?1)?$/, /^(purchase price|cost|cost price|(birim |ortalama |son )?(maliyet|maliyeti)( fiyati)?)$/, /^(son |birim |net )?(alis|gelis)( ?1)?$/],
  sale: [
    /^(perakende |birim |net |guncel )?satis( birim)? (fiyat|fiyati)( ?1)?$/, /^(sale price|sales price|selling price|psf|(perakende|etiket|raf|magaza|market|liste|pesin|nakit|guncel) (fiyat|fiyati))( ?1)?$/,
    /^((urun |birim )?(fiyat|fiyati)|price|satis)( ?1)?$/,
  ],
  discount: [/^(indirimli|kampanyali|kampanya|promosyon|promosyonlu|firsat|aktuel|indirim)( satis)? (fiyat|fiyati)$/, /^(indirimli|discount price|discounted price)$/],
  vat: [/^(urun )?(kdv|vergi)( orani| yuzdesi| yuzde)?$/, /^(satis|perakende) kdv( orani| yuzdesi)?$|^kdv satis$|^(vat|tax)( rate)?$/, /^(alis|toptan) kdv( orani| yuzdesi)?$/],
  stock: [
    /^(mevcut |guncel |kalan |eldeki |toplam |depo |acilis |baslangic |devir )?(stok|stogu) (miktari|miktar|adedi|adet|mevcudu|bakiyesi|bakiye)$/,
    /^((mevcut |guncel |kalan |eldeki |toplam |depo |acilis |baslangic )?stok|(kalan |eldeki |mevcut |depo )?miktar|miktari|quantity|qty|stock)$/, /^(mevcut|bakiye|kalan|adet|adedi|envanter|eldeki)$/,
  ],
  minimum: [/^(min|minimum|asgari|kritik|en az)( stok)?( miktari| miktar| seviyesi| seviye| adedi)?$/, /^(stok (min|minimum)|emniyet stogu|min stock)$/],
  maximum: [/^(max|maks|maksimum|maximum|azami|en cok|en fazla)( stok)?( miktari| miktar| seviyesi| seviye| adedi)?$/, /^(stok (max|maksimum|maximum)|max stock)$/],
  location: [/^(raf|konum|konumu|lokasyon|raf konum|raf (yeri|no|kodu|adi|numarasi))$/, /^(yer|yeri|depo yeri|stok yeri|location|shelf)$/],
  description: [/^(urun |stok )?(aciklama|aciklamasi)( ?1)?$/, /^(detay|detayi|not|notu|notlar|ozellik|ozellikler|ozellikleri|description|notes?)$/],
  expiry: [/^(skt|stt|tett|miad|miat|son (kullanma|kullanim|tuketim|tuk|kul)( tarihi| tar| trh)?|expiry( date)?|expiration date)$/, /\bson (kullan|tuket)/, /^skt\b/],
  batch: [/^(parti|lot|parti lot|lot parti|seri lot)( no| numarasi| kodu)?$/, /^batch( no| number)?$/],
};
const PRICES: ImportField[] = ['purchase', 'sale', 'discount'];

export function guessMapping(header: Cell[]): Mapping {
  const keys = header.map(matchKey);
  const used = new Set<number>();
  let mapping: Mapping = {};
  const depth = Math.max(...IMPORT_FIELDS.map((f) => PATTERNS[f].length));
  for (let level = 0; level < depth; level++) {
    for (const field of IMPORT_FIELDS) {
      const pattern = PATTERNS[field][level];
      if (!pattern || (mapping[field] && field !== 'barcode')) continue;
      const found = keys.flatMap((key, i) => (key && key.length <= 40 && !used.has(i) && pattern.test(key) ? [i] : []));
      // Aynı fiyatın iki yazımı varsa KDV dahil olan seçilir.
      if (PRICES.includes(field)) found.sort((a, b) => Number(headerVat(header[a]) === 'excluded') - Number(headerVat(header[b]) === 'excluded') || a - b);
      const columns = field === 'barcode' ? [...(mapping.barcode ?? []), ...found].sort((a, b) => a - b) : found.slice(0, 1);
      if (!columns.length) continue;
      columns.forEach((c) => used.add(c));
      mapping[field] = columns;
    }
  }
  // Tek seviyeli gruplama bu uygulamada kategoridir; bazı programlar ürün adına "Açıklama" der.
  if (mapping.group && !mapping.category) mapping = assignColumns({ ...mapping, group: undefined }, 'category', mapping.group);
  if (mapping.description && !mapping.name && (mapping.barcode || mapping.sale)) mapping = assignColumns({ ...mapping, description: undefined }, 'name', mapping.description);
  return mapping;
}
export const mappedFields = (mapping: Mapping): ImportField[] => IMPORT_FIELDS.filter((f) => mapping[f]?.length);
