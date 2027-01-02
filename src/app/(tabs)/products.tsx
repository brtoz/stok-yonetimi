import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';

import { useProductFiles } from '@/features/import/useProductFiles';
import { DEFAULT_FILTER, FilterSheet, SortSheet, type ListFilter } from '@/features/products/FilterSheet';
import { ProductCard } from '@/features/products/ProductCard';
import { getCategory } from '@/services/categories';
import { countProducts, listProducts, PRODUCT_SORTS, type StockFilter } from '@/services/products';
import { colors, radius, spacing } from '@/theme';
import { BranchFilter, Button, Chip, ChipRow, EmptyState, ErrorState, Icon, IconButton, ListRow, Loading, Screen, SearchBar, Sheet, Txt, useBranches, useDebounced, useQuery, type IconName } from '@/ui';

const PAGE = 50;
const STOCK_FILTERS: { value: StockFilter; label: string }[] = [
  { value: 'all', label: 'Tümü' }, { value: 'in', label: 'Stokta' }, { value: 'critical', label: 'Kritik' }, { value: 'out', label: 'Tükendi' },
];

export default function ProductsScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ stock?: string }>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ListFilter>(DEFAULT_FILTER);
  const [branch, setBranch] = useState<number | null>(null);
  const multi = useBranches()?.multi;
  const branchId = multi && branch ? branch : undefined;
  const [paging, setPaging] = useState({ key: '', pages: 1 });
  const [sheet, setSheet] = useState<'sort' | 'filter' | 'excel' | null>(null);
  const files = useProductFiles();

  // Sekme açık kaldığı için ?stock= bir kez uygulanıp adresten silinir; aynı bağlantı sonra yeniden çalışır.
  const [applied, setApplied] = useState<string>();
  if (params.stock !== applied) {
    setApplied(params.stock);
    const stock = STOCK_FILTERS.find((s) => s.value === params.stock)?.value;
    if (stock) {
      setFilter({ ...DEFAULT_FILTER, stock });
      setSearch('');
      setBranch(null);
    }
  }
  useEffect(() => {
    if (params.stock) navigation.setParams({ stock: undefined } as never);
  }, [navigation, params.stock]);

  const query = useDebounced(search);
  const key = JSON.stringify([query, filter, branchId]);
  const limit = PAGE * (paging.key === key ? paging.pages : 1);
  const { data, error, refresh } = useQuery(async (db) => {
    const where = { ...filter, search: query, branchId };
    const [items, total] = [await listProducts(db, { ...where, limit }), await countProducts(db, where)];
    const { categoryId, groupId } = filter;
    return {
      key, items, total,
      // Aranan ürün pasifse boş sonuçta bunu söyleyebilmek için
      hidden: total === 0 && !filter.archived ? await countProducts(db, { ...where, archived: true }) : 0,
      any: total > 0 || (await countProducts(db)) + (await countProducts(db, { archived: true })) > 0,
      category: categoryId ? (await getCategory(db, categoryId))?.name : undefined,
      group: groupId ? (await getCategory(db, groupId))?.name : undefined,
    };
  }, [key, limit]);

  const patch = (change: Partial<ListFilter>) => setFilter((f) => ({ ...f, ...change }));
  const reset = () => { setSearch(''); setBranch(null); setFilter((f) => ({ ...DEFAULT_FILTER, sort: f.sort, descending: f.descending })); };
  const more = () => { if (data?.key === key && data.items.length < data.total && data.items.length >= limit) setPaging({ key, pages: limit / PAGE + 1 }); };

  const tags = [
    filter.categoryId === null ? { label: 'Kategorisiz', clear: { categoryId: undefined } } : filter.categoryId ? { label: data?.category ?? 'Kategori', clear: { categoryId: undefined, groupId: undefined } } : null,
    filter.groupId ? { label: data?.group ?? 'Grup', clear: { groupId: undefined } } : null,
    filter.archived ? { label: 'Pasif ürünler', clear: { archived: false } } : null,
  ].filter((t) => t !== null);

  const empty = () => {
    if (!data) return undefined;
    if (!data.any) {
      return (
        <View>
          <EmptyState icon="cube-outline" title="Henüz ürün yok" message="İlk ürününüzü ekleyin ya da hazır ürün listenizi Excel dosyasından aktarın." action={{ label: 'Ürün ekle', onPress: () => router.push('/product/new') }} />
          <Button kind="secondary" icon="document-text-outline" title="Excel’den ürün aktar" onPress={() => router.push('/product/import')} style={styles.emptyImport} />
        </View>
      );
    }
    if (data.hidden) return <EmptyState icon="archive-outline" title="Aktif ürünlerde sonuç yok" message={`Pasif ürünlerde ${data.hidden} sonuç var.`} action={{ label: 'Pasif ürünleri göster', onPress: () => patch({ archived: true }) }} />;
    return <EmptyState icon="search-outline" title="Eşleşen ürün yok" message="Aramayı veya filtreleri değiştirin." action={{ label: 'Filtreleri temizle', onPress: reset }} />;
  };

  return (
    <Screen scroll={false} topInset contentStyle={styles.screen}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Txt variant="title" accessibilityRole="header" style={styles.flex}>Ürünler</Txt>
          {files.busy ? <ActivityIndicator color={colors.primary} style={styles.busy} /> : <IconButton name="ellipsis-vertical" label="Excel işlemleri" onPress={() => setSheet('excel')} />}
          <IconButton name="add" label="Ürün ekle" color="#FFF" onPress={() => router.push('/product/new')} style={styles.add} />
        </View>
        <SearchBar value={search} onChangeText={setSearch} placeholder="Ürün adı, marka veya barkod" onScan={() => router.push('/scan')} />
        <ChipRow>{STOCK_FILTERS.map((s) => <Chip key={s.value} label={s.label} selected={filter.stock === s.value} onPress={() => patch({ stock: s.value })} />)}</ChipRow>
        <BranchFilter value={branch} onChange={setBranch} />
        <View style={styles.tools}>
          <Txt variant="small" style={styles.flex}>{data ? `${data.total} ürün` : ''}</Txt>
          <Tool icon={filter.descending ? 'arrow-down' : 'arrow-up'} label={PRODUCT_SORTS[filter.sort].label} hint="Sıralamayı değiştir" onPress={() => setSheet('sort')} />
          <Tool icon="funnel-outline" label={tags.length ? `Filtre (${tags.length})` : 'Filtre'} hint="Filtreleri aç" onPress={() => setSheet('filter')} />
        </View>
        {tags.length ? <ChipRow>{tags.map((t) => <Chip key={t.label} icon="close" label={t.label} onPress={() => patch(t.clear)} />)}</ChipRow> : null}
      </View>
      {error && data?.key !== key ? <ErrorState message={error} onRetry={() => void refresh()} /> : !data ? <Loading /> : (
        <FlatList key={data.key} data={data.items} keyExtractor={(p) => String(p.id)} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          renderItem={({ item }) => <ProductCard product={item} byBranch={branchId !== undefined} onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(item.id) } })} />}
          onEndReached={more} onEndReachedThreshold={0.6} ListEmptyComponent={empty()}
          ListFooterComponent={data.items.length < data.total ? <ActivityIndicator color={colors.primary} style={styles.footer} /> : undefined} />
      )}
      <SortSheet visible={sheet === 'sort'} onClose={() => setSheet(null)} filter={filter} onChange={patch} />
      <FilterSheet visible={sheet === 'filter'} onClose={() => setSheet(null)} filter={filter} onChange={patch} />
      <Sheet visible={sheet === 'excel'} onClose={() => setSheet(null)} title="Excel işlemleri">
        <View>
          <ListRow icon="cloud-download-outline" title="Excel’den ürün aktar" subtitle="Ürünleri dosyadan ekleyin ya da güncelleyin" chevron onPress={() => { setSheet(null); router.push('/product/import'); }} />
          <ListRow icon="share-outline" title="Ürün listesini Excel’e aktar" subtitle="Bütün ürünler, pasifler dahil" onPress={() => { setSheet(null); files.shareList(); }} />
          <ListRow icon="document-outline" title="Boş şablonu al" subtitle="Doldurup aktarabileceğiniz örnek dosya" onPress={() => { setSheet(null); files.shareTemplate(); }} />
        </View>
      </Sheet>
    </Screen>
  );
}

const Tool = ({ icon, label, hint, onPress }: { icon: IconName; label: string; hint: string; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={`${hint}: ${label}`} onPress={onPress} style={({ pressed }) => [styles.tool, pressed && { opacity: 0.6 }]}>
    <Icon name={icon} size={16} color={colors.primary} />
    <Txt variant="small" color={colors.primary} style={styles.toolText}>{label}</Txt>
  </Pressable>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  screen: { gap: spacing.sm },
  header: { paddingHorizontal: spacing.lg, gap: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center' },
  add: { backgroundColor: colors.primary, borderRadius: radius.md },
  busy: { width: 44, height: 44 },
  emptyImport: { alignSelf: 'center', minWidth: 220 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  tool: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 },
  toolText: { fontWeight: '600' },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md, flexGrow: 1 },
  footer: { padding: spacing.lg },
});
