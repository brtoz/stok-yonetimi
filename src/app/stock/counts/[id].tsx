import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, View } from 'react-native';

import { CountDifference } from '@/features/stock/CountDifference';
import { getStockCount } from '@/features/stock/queries';
import { formatDateTime } from '@/lib/dates';
import { getStockCountItems } from '@/services/stock';
import { spacing } from '@/theme';
import { Card, EmptyState, ErrorState, InfoRow, Loading, Screen, Segmented, Txt, useBranches, useQuery } from '@/ui';

export default function CountDetailScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const multi = useBranches()?.multi;
  const [filter, setFilter] = useState<'all' | 'diff'>('all');
  const { data, error, refresh } = useQuery(async (db) => ({ count: await getStockCount(db, id), items: await getStockCountItems(db, id) }), [id]);
  const title = <Stack.Screen options={{ title: 'Sayım ayrıntısı' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}</Screen>;
  if (!data.count) return <Screen>{title}<EmptyState title="Sayım bulunamadı" action={{ label: 'Sayım geçmişi', onPress: () => router.replace('/stock/counts') }} /></Screen>;
  const { count, items } = data;
  const differing = items.filter((i) => i.counted_quantity !== i.system_quantity);
  return (
    <Screen scroll={false}>
      {title}
      <FlatList data={filter === 'diff' ? differing : items} keyExtractor={(i) => String(i.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        ListHeaderComponent={
          <View style={{ gap: spacing.md, paddingBottom: spacing.xs }}>
            <Card>
              <InfoRow label="Tarih" value={formatDateTime(count.created_at)} />
              {multi ? <InfoRow label="Şube" value={count.branch_name} /> : null}
              <InfoRow label="Sayılan ürün" value={String(items.length)} />
              <InfoRow label="Farklı çıkan" value={String(differing.length)} />
              {count.note ? <InfoRow label="Not" value={count.note} /> : null}
            </Card>
            <Segmented options={[{ value: 'all', label: `Tümü (${items.length})` }, { value: 'diff', label: `Farklar (${differing.length})` }]} value={filter} onChange={setFilter} />
          </View>
        }
        renderItem={({ item }) => (
          <Card accessibilityLabel={item.product_name} onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(item.product_id) } })}>
            <Txt variant="strong">{item.product_name}</Txt>
            <CountDifference system={item.system_quantity} counted={item.counted_quantity} unit={item.unit} />
          </Card>
        )}
        ListEmptyComponent={<EmptyState icon="checkmark-circle-outline" title="Fark yok" message="Sayılan miktarların hepsi sistemdeki stokla aynıydı." />} />
    </Screen>
  );
}
