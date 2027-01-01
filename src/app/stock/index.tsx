import { router, Stack, useLocalSearchParams, type Href } from 'expo-router';
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { formatMoney, formatQty } from '@/lib/numbers';
import { stockStatus } from '@/services/domain';
import { listProducts, type StockFilter } from '@/services/products';
import { getStockReport } from '@/services/reports';
import { colors, radius, spacing } from '@/theme';
import {
  Badge, BranchFilter, Chip, ChipRow, EmptyState, ErrorState, Icon, Loading, ProductImage, Screen, SearchBar, StatCard, StatGrid, StockBadge, Txt, useBranches, useDebounced, useQuery, type IconName,
} from '@/ui';

const ACTIONS: { label: string; icon: IconName; href: Href }[] = [
  { label: 'Giriş', icon: 'add-circle-outline', href: '/stock/adjust?type=manual_in' },
  { label: 'Çıkış', icon: 'remove-circle-outline', href: '/stock/adjust?type=manual_out' },
  { label: 'Fire', icon: 'trash-outline', href: '/stock/adjust?type=waste' },
  { label: 'Sayım', icon: 'clipboard-outline', href: '/stock/count' },
  { label: 'Hareketler', icon: 'swap-vertical-outline', href: '/stock/movements' },
];
type Filter = StockFilter | 'passive';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'Tümü' }, { value: 'critical', label: 'Kritik' }, { value: 'out', label: 'Tükendi' }, { value: 'in', label: 'Stokta olan' },
];
const PASSIVE: (typeof FILTERS)[number] = { value: 'passive', label: 'Pasif' };

export default function StockScreen() {
  const params = useLocalSearchParams<{ branch?: string }>();
  const [branch, setBranch] = useState<number | null>(Number(params.branch) || null);
  const branches = useBranches();
  const branchId = branches?.multi && branch ? branch : undefined;
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const query = useDebounced(search);
  const { data: report } = useQuery((db) => getStockReport(db, branchId), [branchId]);
  const passive = filter === 'passive';
  const passiveHint = report?.passiveCount ? `${report.passiveCount} pasif ürün dahil` : undefined;
  const showPassive = passiveHint ? () => setFilter('passive') : undefined;
  const { items, error, refresh, hasMore, loadMore } = usePaged((db, limit) => listProducts(db, { search: query, stock: passive ? 'in' : filter, archived: passive, sort: 'name', limit, branchId }), [query, filter, branchId]);

  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Stok durumu' }} />
      <FlatList data={items ?? []} keyExtractor={(p) => String(p.id)} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        onEndReached={loadMore} onEndReachedThreshold={0.6}
        ListHeaderComponent={
          <View style={styles.header}>
            <View style={styles.actions}>
              {ACTIONS.map((a) => (
                <Pressable key={a.label} accessibilityRole="button" accessibilityLabel={a.label} onPress={() => router.push(a.href)} style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}>
                  <View style={styles.actionIcon}><Icon name={a.icon} color={colors.primary} /></View>
                  <Txt variant="small" color={colors.text} numberOfLines={1} style={styles.actionText}>{a.label}</Txt>
                </Pressable>
              ))}
            </View>
            <BranchFilter value={branch} onChange={setBranch} />
            {report ? (
              <StatGrid>
                <StatCard label="Stok değeri (maliyet)" value={formatMoney(report.costValue)} icon="cube-outline" hint={passiveHint} onPress={showPassive} />
                <StatCard label="Stok değeri (satış)" value={formatMoney(report.saleValue)} icon="pricetag-outline" tone="success" hint={passiveHint} onPress={showPassive} />
                <StatCard label="Kritik seviyede" value={String(report.criticalCount)} icon="alert-circle-outline" tone="warning" hint={branchId ? 'Tüm şubelerin toplamına göre' : undefined} onPress={() => setFilter('critical')} />
                <StatCard label="Tükendi" value={String(report.outCount)} icon="close-circle-outline" tone="danger" onPress={() => setFilter('out')} />
              </StatGrid>
            ) : null}
            <SearchBar value={search} onChangeText={setSearch} placeholder="Ürün adı veya barkod" />
            <ChipRow>{(passiveHint || passive ? [FILTERS[0], PASSIVE, ...FILTERS.slice(1)] : FILTERS).map((f) => <Chip key={f.value} label={f.label} selected={f.value === filter} onPress={() => setFilter(f.value)} />)}</ChipRow>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" accessibilityLabel={`${item.name}, stok ${formatQty(branchId ? item.branch_stock : item.stock_quantity, item.unit)}`}
            onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(item.id) } })} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
            <ProductImage product={item} size={44} />
            <View style={{ flex: 1 }}>
              <Txt variant="strong" numberOfLines={2}>{item.name}</Txt>
              {branchId && item.stock_quantity !== item.branch_stock ? <Txt variant="small">Toplam {formatQty(item.stock_quantity, item.unit)}</Txt> : null}
              {item.minimum_stock ? <Txt variant="small">En az {formatQty(item.minimum_stock, item.unit)}</Txt> : null}
            </View>
            <View style={{ alignItems: 'flex-end', gap: 4 }}>
              <Txt variant="strong" style={{ fontVariant: ['tabular-nums'] }}>{formatQty(branchId ? item.branch_stock : item.stock_quantity, item.unit)}</Txt>
              {passive ? <Badge label="Pasif" /> : branchId && item.branch_stock <= 0 && item.stock_quantity > 0 ? <Badge label="Bu şubede yok" tone="danger" />
                : stockStatus(item.stock_quantity, item.minimum_stock) !== 'ok' ? <StockBadge product={item} /> : null}
            </View>
          </Pressable>
        )}
        ListEmptyComponent={!items ? (error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />)
          : query || filter !== 'all' ? <EmptyState icon="search-outline" title="Ürün bulunamadı" action={{ label: 'Filtreyi temizle', onPress: () => { setSearch(''); setFilter('all'); } }} />
          : <EmptyState icon="cube-outline" title="Henüz ürün yok" message="Stok takibi için ilk ürününüzü ekleyin." action={{ label: 'Ürün ekle', onPress: () => router.push('/product/new') }} />}
        ListFooterComponent={<ListFooter hasMore={hasMore} />} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.md, paddingBottom: spacing.xs },
  actions: { flexDirection: 'row', justifyContent: 'space-between' },
  action: { flex: 1, alignItems: 'center', gap: 6 },
  actionIcon: { width: 48, height: 48, borderRadius: 16, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  actionText: { fontSize: 12, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 64, padding: spacing.md, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
});
