import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, View } from 'react-native';

import { periodRange, type DayRange } from '@/lib/dates';
import { ListFooter } from '@/features/stock/ListFooter';
import { MovementRow } from '@/features/stock/MovementRow';
import { hasSource, movementSource } from '@/features/stock/queries';
import { usePaged } from '@/features/stock/usePaged';
import type { MovementType } from '@/services/domain';
import { getProduct } from '@/services/products';
import { listMovements, type StockMovement } from '@/services/stock';
import { spacing } from '@/theme';
import { BranchFilter, Chip, ChipRow, EmptyState, ErrorState, Loading, RangePicker, Screen, Txt, useAction, useBranches, useQuery, type RangeValue } from '@/ui';

const GROUPS: { key: string; label: string; types?: MovementType[] }[] = [
  { key: 'all', label: 'Tümü' },
  { key: 'purchase', label: 'Alış', types: ['purchase', 'return_out'] },
  { key: 'sale', label: 'Satış ve iade', types: ['sale', 'sale_cancel', 'return_in'] },
  { key: 'manual', label: 'Manuel', types: ['manual_in', 'manual_out'] },
  { key: 'waste', label: 'Fire', types: ['waste'] },
  { key: 'count', label: 'Sayım', types: ['count_surplus', 'count_shortage'] },
  { key: 'transfer', label: 'Transfer', types: ['transfer_in', 'transfer_out'] },
];

export default function MovementsScreen() {
  const params = useLocalSearchParams<{ productId?: string; branch?: string }>();
  const [branch, setBranch] = useState<number | null>(Number(params.branch) || null);
  const multi = useBranches()?.multi;
  const productId = Number(params.productId) || undefined;
  const [group, setGroup] = useState('all');
  const [range, setRange] = useState<RangeValue | null>(null);
  const { run } = useAction();
  const { data: product } = useQuery((db) => (productId ? getProduct(db, productId) : Promise.resolve(null)), [productId]);
  const filter: DayRange | undefined = range?.range;
  const { items, error, refresh, hasMore, loadMore } = usePaged(
    (db, limit) => listMovements(db, { productId, branchId: branch ?? undefined, types: GROUPS.find((g) => g.key === group)?.types, range: filter, limit }),
    [productId, branch, group, filter?.from, filter?.to],
  );
  const open = async (movement: StockMovement) => {
    const href = await run((db) => movementSource(db, movement));
    if (href) router.push(href);
  };
  const filtered = group !== 'all' || !!range || branch !== null;

  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Stok hareketleri' }} />
      <FlatList data={items ?? []} keyExtractor={(m) => String(m.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        onEndReached={loadMore} onEndReachedThreshold={0.6}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, paddingBottom: spacing.sm }}>
            {product ? <Txt variant="heading">{product.name}</Txt> : null}
            <ChipRow>
              <Chip icon="calendar-outline" label={range ? 'Tarihi kaldır' : 'Tarih seç'} selected={!!range} onPress={() => setRange(range ? null : { period: 'month', range: periodRange('month') })} />
              {GROUPS.filter((g) => multi || g.key !== 'transfer').map((g) => <Chip key={g.key} label={g.label} selected={g.key === group} onPress={() => setGroup(g.key)} />)}
            </ChipRow>
            <BranchFilter value={branch} onChange={setBranch} />
            {range ? <RangePicker value={range} onChange={setRange} /> : null}
          </View>
        }
        renderItem={({ item }) => <MovementRow movement={item} showProduct={!productId} showBranch={multi} onPress={hasSource(item) ? () => void open(item) : undefined} />}
        ListEmptyComponent={items ? (
          <EmptyState icon="swap-vertical-outline" title={filtered ? 'Uygun hareket yok' : 'Henüz stok hareketi yok'}
            message={filtered ? 'Süzgeçleri değiştirip tekrar bakın.' : 'Alış, satış ve sayımlar burada listelenir.'}
            action={filtered ? { label: 'Filtreyi temizle', onPress: () => { setGroup('all'); setRange(null); setBranch(null); } } : undefined} />
        ) : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}
        ListFooterComponent={<ListFooter hasMore={hasMore} />} />
    </Screen>
  );
}
