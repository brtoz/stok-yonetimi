import { Pressable, StyleSheet, View } from 'react-native';

import { listCategories } from '@/services/categories';
import { PRODUCT_SORTS, type ProductSort, type StockFilter } from '@/services/products';
import { colors, spacing, TOUCH } from '@/theme';
import { Button, ErrorState, Icon, Loading, Segmented, SelectField, Sheet, SwitchRow, Txt, useQuery } from '@/ui';

export interface ListFilter {
  stock: StockFilter;
  /** undefined: hepsi, null: kategorisiz */
  categoryId?: number | null;
  groupId?: number;
  archived: boolean;
  sort: ProductSort;
  descending: boolean;
}
export const DEFAULT_FILTER: ListFilter = { stock: 'all', archived: false, sort: 'name', descending: false };

const SORT_KEYS = Object.keys(PRODUCT_SORTS) as ProductSort[];
const DIRECTIONS: Record<'text' | 'number' | 'date', [string, string]> = { text: ['A → Z', 'Z → A'], number: ['Düşükten yükseğe', 'Yüksekten düşüğe'], date: ['Eskiden yeniye', 'Yeniden eskiye'] };
const KIND: Record<ProductSort, keyof typeof DIRECTIONS> = { name: 'text', barcode: 'number', category: 'text', stock: 'number', purchase: 'number', sale: 'number', created: 'date' };

type Props = { filter: ListFilter; onChange: (patch: Partial<ListFilter>) => void; visible: boolean; onClose: () => void };

export function SortSheet({ filter, onChange, visible, onClose }: Props) {
  const [asc, desc] = DIRECTIONS[KIND[filter.sort]];
  return (
    <Sheet visible={visible} onClose={onClose} title="Sıralama">
      <View>
        {SORT_KEYS.map((sort) => (
          <Pressable key={sort} accessibilityRole="radio" accessibilityState={{ checked: sort === filter.sort }} onPress={() => onChange({ sort })} style={styles.option}>
            <Txt variant={sort === filter.sort ? 'strong' : 'body'} style={styles.flex}>{PRODUCT_SORTS[sort].label}</Txt>
            {sort === filter.sort ? <Icon name="checkmark" color={colors.primary} /> : null}
          </Pressable>
        ))}
      </View>
      <Segmented options={[{ value: 'asc', label: asc }, { value: 'desc', label: desc }]} value={filter.descending ? 'desc' : 'asc'} onChange={(v) => onChange({ descending: v === 'desc' })} />
      <Button title="Tamam" onPress={onClose} />
    </Sheet>
  );
}

export function FilterSheet({ filter, onChange, visible, onClose }: Props) {
  const { data: categories, error, refresh } = useQuery((db) => listCategories(db));
  const { data: groups } = useQuery((db) => (filter.categoryId ? listCategories(db, filter.categoryId) : Promise.resolve([])), [filter.categoryId]);
  const groupOptions = (groups ?? []).filter((g) => g.parent_id === filter.categoryId).map((g) => ({ value: g.id, label: g.name }));
  return (
    <Sheet visible={visible} onClose={onClose} title="Filtreler">
      {categories ? (
        <View style={{ gap: spacing.md }}>
          <SelectField label="Kategori" value={filter.categoryId === undefined ? 'all' : filter.categoryId ?? 'none'} searchable={categories.length > 8}
            options={[{ value: 'all', label: 'Tüm kategoriler' }, { value: 'none', label: 'Kategorisiz' }, ...categories.map((c) => ({ value: c.id, label: c.name, icon: c.icon, color: c.color }))]}
            onChange={(v) => onChange({ categoryId: v === 'all' ? undefined : v === 'none' ? null : Number(v), groupId: undefined })} />
          {groupOptions.length ? (
            <SelectField label="Ürün grubu" value={filter.groupId ?? 'all'} options={[{ value: 'all', label: 'Tüm gruplar' }, ...groupOptions]} searchable={groupOptions.length > 8}
              onChange={(v) => onChange({ groupId: v === 'all' ? undefined : Number(v) })} />
          ) : null}
          <SwitchRow label="Pasif ürünleri göster" description="Satıştan kaldırılmış ürünler listelenir." value={filter.archived} onChange={(archived) => onChange({ archived })} />
        </View>
      ) : error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}
      <Button title="Tamam" onPress={onClose} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  option: { minHeight: TOUCH, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: colors.border },
});
