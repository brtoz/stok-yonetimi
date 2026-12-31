import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { FlatList } from 'react-native';

import { formatDay, formatTime } from '@/lib/dates';
import { listStockCounts } from '@/services/stock';
import { spacing } from '@/theme';
import { Badge, BranchFilter, Button, Card, EmptyState, ErrorState, ListRow, Loading, Screen, useBranches, useQuery } from '@/ui';

export default function CountsScreen() {
  const [branchId, setBranchId] = useState<number | null>(null);
  const multi = useBranches()?.multi;
  const { data, error, refresh } = useQuery((db) => listStockCounts(db, branchId ?? undefined), [branchId]);
  return (
    <Screen scroll={false} footer={<Button title="Yeni sayım" icon="add" onPress={() => router.push('/stock/count')} />}>
      <Stack.Screen options={{ title: 'Sayım geçmişi' }} />
      <FlatList data={data ?? []} keyExtractor={(c) => String(c.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        ListHeaderComponent={multi ? <BranchFilter value={branchId} onChange={setBranchId} /> : undefined}
        renderItem={({ item }) => (
          <Card style={{ paddingVertical: spacing.xs }}>
            <ListRow icon="clipboard-outline" title={`${formatDay(item.day)}, ${formatTime(item.created_at)}`} subtitle={`${multi ? `${item.branch_name} · ` : ''}${item.item_count} ürün sayıldı${item.note ? ` · ${item.note}` : ''}`}
              right={<Badge label={item.difference_count ? `${item.difference_count} fark` : 'Fark yok'} tone={item.difference_count ? 'warning' : 'success'} />}
              chevron onPress={() => router.push({ pathname: '/stock/counts/[id]', params: { id: String(item.id) } })} />
          </Card>
        )}
        ListEmptyComponent={data ? <EmptyState icon="clipboard-outline" title={branchId ? 'Bu şubede sayım yok' : 'Henüz sayım yok'} message="Tamamladığınız sayımlar, sayım öncesi ve sonrası miktarlarla burada saklanır." />
          : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />} />
    </Screen>
  );
}
