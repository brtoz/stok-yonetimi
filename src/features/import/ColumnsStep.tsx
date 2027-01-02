import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { colors, spacing } from '@/theme';
import { Button, Card, Divider, ListRow, Notice, Screen, Section, Segmented, SelectField, Txt } from '@/ui';

import { assignColumn, assignColumns, guessMapping, headerKey, headerVat, IMPORT_LABELS, mappedFields, mappingProblem, type ImportField, type VatMode } from './fields';
import { StepBar } from './parts';
import type { ImportOptions } from './plan';
import { columnsOf, type Layout } from './read';
import type { ImportSession } from './session';
import { shownCell } from './values';

const MAIN: ImportField[] = ['name', 'barcode', 'sale', 'purchase', 'vat', 'stock', 'unit', 'category'];
const RARE: ImportField[] = ['group', 'brand', 'discount', 'minimum', 'maximum', 'location', 'description', 'expiry', 'batch'];
const VAT_OPTIONS: { value: VatMode; label: string }[] = [{ value: 'included', label: 'KDV dahil' }, { value: 'excluded', label: 'KDV hariç' }];
/** Sütunu seçilmemiş alanın sonucu */
const MISSING: Partial<Record<ImportField, string>> = {
  barcode: 'Seçilmezse ürünler yalnızca adına göre eşleştirilir.',
  sale: 'Satış fiyatı olmayan yeni ürünler siz izin vermedikçe eklenmez.',
  purchase: 'Seçilmezse stok maliyeti ve kâr hesaplanamaz.',
  vat: 'Seçilmezse ayarlardaki varsayılan oran kullanılır.',
  unit: 'Seçilmezse adet sayılır.',
  stock: 'Seçilmezse yeni ürünler stoksuz eklenir.',
};
const SHOWN_UNUSED = 5;

export function ColumnsStep({ session, onSheet, onChange, onNext }: {
  session: ImportSession; onSheet: (sheet: number) => void; onChange: (patch: { layout?: Layout; options?: ImportOptions }) => void; onNext: () => void;
}) {
  const { file, sheet, layout, options, remembered } = session;
  const table = file.tables[sheet];
  const { header, mapping } = layout;
  const [rare, setRare] = useState(false);
  const [extraBarcode, setExtraBarcode] = useState(false);
  const [allUnused, setAllUnused] = useState(false);

  const columns = columnsOf(table, header);
  const owner = new Map(mappedFields(mapping).flatMap((f) => mapping[f]!.map((c) => [c, f] as const)));
  const unused = columns.filter((c) => !owner.has(c.index) && c.sample);
  const problem = mappingProblem(mapping);
  const headerOptions = [
    { value: -1, label: 'Başlık satırı yok' },
    ...table.rows.slice(0, 40).map((r, i) => ({ value: i, label: `${r.line}. satır`, description: r.cells.map((_, c) => shownCell(r, c)).filter(Boolean).join(' · ').slice(0, 90) })),
  ];
  const choices = (field: ImportField) => [
    { value: -1, label: 'Yok' },
    ...columns.map(({ index, name, sample }) => {
      const used = owner.get(index);
      return { value: index, label: name, description: [used && used !== field ? `Şu an: ${IMPORT_LABELS[used]}` : null, sample ? `Örnek: ${sample}` : 'Boş sütun'].filter(Boolean).join('\n') };
    }),
  ];
  const sample = (column: number | undefined) => { const text = column === undefined ? '' : columns[column]?.sample; return text ? `Örnek: ${text}` : column === undefined ? undefined : 'Bu sütun boş görünüyor.'; };

  const setField = (field: ImportField, column: number) => {
    const next: { layout: Layout; options?: ImportOptions } = { layout: { header, mapping: assignColumn(mapping, field, column < 0 ? null : column) } };
    // Yeni sütunun başlığı KDV'yi açıkça söylüyorsa seçim ona uyar.
    const vat = header === null || column < 0 ? null : headerVat(table.rows[header].cells[column]);
    if (vat && field === 'purchase') next.options = { ...options, purchaseVat: vat };
    if (vat && field === 'sale') next.options = { ...options, saleVat: vat };
    onChange(next);
  };
  const barcodes = mapping.barcode ?? [];
  const setBarcode = (at: number, column: number) => {
    const next = column < 0 ? barcodes.filter((_, i) => i !== at) : Object.assign([...barcodes], { [at]: column });
    onChange({ layout: { header, mapping: assignColumns(mapping, 'barcode', next) } });
    setExtraBarcode(false);
  };

  const select = (field: ImportField) => {
    const column = mapping[field]?.[0];
    return (
      <SelectField key={field} label={IMPORT_LABELS[field]} required={field === 'name'} value={column ?? -1} options={choices(field)} searchable={columns.length > 12}
        onChange={(c) => (field === 'barcode' ? setBarcode(0, c) : setField(field, c))} hint={sample(column) ?? MISSING[field]} error={field === 'name' ? problem : null} />
    );
  };
  const barcodeFields = (
    <View key="barcode" style={styles.fields}>
      {select('barcode')}
      {barcodes.slice(1).map((column, i) => (
        <SelectField key={column} label={`${i + 2}. barkod sütunu`} value={column} options={choices('barcode')} searchable={columns.length > 12} onChange={(c) => setBarcode(i + 1, c)} hint={sample(column)} />
      ))}
      {extraBarcode ? <SelectField label={`${barcodes.length + 1}. barkod sütunu`} value={-1} options={choices('barcode')} searchable={columns.length > 12} onChange={(c) => setBarcode(barcodes.length, c)} /> : null}
      {barcodes.length && unused.length && !extraBarcode ? <Button kind="ghost" icon="add" title="Başka barkod sütunu ekle" onPress={() => setExtraBarcode(true)} /> : null}
    </View>
  );
  const rareMapped = RARE.filter((f) => mapping[f]);
  const chosen = (field: ImportField) => {
    const name = columns[mapping[field]![0]]?.name;
    return headerKey(name) === headerKey(IMPORT_LABELS[field]) ? IMPORT_LABELS[field] : `${IMPORT_LABELS[field]} (${name})`;
  };
  const rowCount = table.rows.length - (header === null ? 0 : header + 1);

  return (
    <Screen footer={(
      <>
        {problem ? <Txt variant="small" color={colors.danger} style={styles.center}>{problem}</Txt> : null}
        <Button title="Önizlemeye geç" disabled={!!problem} onPress={onNext} />
      </>
    )}>
      <StepBar current={1} />
      <Card style={styles.fields}>
        <ListRow icon="document-text-outline" title={file.name} subtitle={header === null ? `${rowCount} satır, başlık satırı yok` : `Başlık ${table.rows[header].line}. satırda, altında ${rowCount} satır var`} />
        {file.tables.length > 1 ? (
          <SelectField label="Sayfa" value={sheet} options={file.tables.map((t, i) => ({ value: i, label: t.name, description: `${t.rows.length} satır` }))} onChange={onSheet} />
        ) : null}
        <SelectField label="Başlık satırı" value={header ?? -1} options={headerOptions}
          onChange={(i) => onChange({ layout: i < 0 ? { header: null, mapping } : { header: i, mapping: guessMapping(table.rows[i].cells) } })} />
      </Card>
      {remembered ? <Notice text="Bu biçimdeki dosyada son yaptığınız seçimler kullanıldı." /> : null}
      {header === null ? <Notice tone="warning" text="Başlık satırı bulunamadı. Sütunları örnek değerlere bakarak seçin." /> : null}

      <Section title="Hangi bilgi hangi sütunda?">
        <Card style={styles.fields}>{MAIN.map((f) => (f === 'barcode' ? barcodeFields : select(f)))}</Card>
      </Section>

      {mapping.purchase || mapping.sale || mapping.discount ? (
        <Section title="Dosyadaki fiyatlar">
          <Card style={styles.fields}>
            {mapping.sale || mapping.discount ? (
              <View style={styles.vat}>
                <Txt variant="strong">Satış fiyatları</Txt>
                <Segmented options={VAT_OPTIONS} value={options.saleVat} onChange={(saleVat) => onChange({ options: { ...options, saleVat } })} />
              </View>
            ) : null}
            {mapping.purchase ? (
              <View style={styles.vat}>
                <Txt variant="strong">Alış fiyatları</Txt>
                <Segmented options={VAT_OPTIONS} value={options.purchaseVat} onChange={(purchaseVat) => onChange({ options: { ...options, purchaseVat } })} />
              </View>
            ) : null}
            <Txt variant="small">
              {options.saleVat === 'excluded' || options.purchaseVat === 'excluded'
                ? 'KDV hariç fiyatlar satırdaki oranla KDV dahil fiyata çevrilir. Oran yazmıyorsa yeni üründe ayarlardaki varsayılan, kayıtlı üründe ürünün kendi oranı kullanılır.'
                : 'Uygulamada bütün fiyatlar KDV dahil saklanır.'}
            </Txt>
          </Card>
        </Section>
      ) : null}

      <Section title="Diğer alanlar" action={{ label: rare ? 'Gizle' : 'Göster', onPress: () => setRare(!rare) }}>
        <Card style={styles.fields}>
          {rare ? RARE.map(select) : (
            <Txt color={colors.textMuted}>{rareMapped.length ? `Seçili: ${rareMapped.map(chosen).join(', ')}` : 'Grup, marka, indirimli fiyat, minimum stok, raf, SKT ve parti no'}</Txt>
          )}
        </Card>
      </Section>

      {unused.length ? (
        <Section title={`Kullanılmayan sütunlar (${unused.length})`}>
          <Card>
            <Txt variant="small">Bunlar aktarılmaz. Gerekli olanı yukarıdaki alanlardan birinde seçin.</Txt>
            {(allUnused ? unused : unused.slice(0, SHOWN_UNUSED)).map((c) => (
              <View key={c.index} style={styles.unused}>
                <Divider />
                <Txt variant="strong">{c.name}</Txt>
                <Txt variant="small" numberOfLines={2}>{c.sample}</Txt>
              </View>
            ))}
            {unused.length > SHOWN_UNUSED ? <Button kind="ghost" title={allUnused ? 'Daha az göster' : `${unused.length - SHOWN_UNUSED} sütun daha`} onPress={() => setAllUnused(!allUnused)} /> : null}
          </Card>
        </Section>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  fields: { gap: spacing.md },
  vat: { gap: 6 },
  center: { textAlign: 'center' },
  unused: { gap: 4 },
});
