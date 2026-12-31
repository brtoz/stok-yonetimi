import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { FlatList } from 'react-native';

import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { formatDateTime } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { listTransfers } from '@/services/branches';
import { spacing } from '@/theme';
import { BranchFilter, Button, Card, EmptyState, ErrorState, ListRow, Loading, Screen, useBranches } from '@/ui';

export default function TransfersScreen() {
  const [branchId, setBranchId] = useState<number | null>(null);
  const multi = useBranches()?.multi;
  const { items, error, refresh, hasMore, loadMore } = usePaged((db, limit) => listTransfers(db, limit, 0, branchId ?? undefined), [branchId]);
  return (
    <Screen scroll={false} footer={multi ? <Button title="Yeni transfer" icon="add" onPress={() => router.push('/transfer/new')} /> : undefined}>
      <Stack.Screen options={{ title: 'Transferler' }} />
      <FlatList data={items ?? []} keyExtractor={(t) => String(t.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }} onEndReached={loadMore} onEndReachedThreshold={0.6}
        ListHeaderComponent={multi ? <BranchFilter value={branchId} onChange={setBranchId} /> : undefined}
        renderItem={({ item }) => (
          <Card style={{ paddingVertical: spacing.xs }}>
            <ListRow icon="swap-horizontal-outline" title={`${item.from_name} → ${item.to_name}`} chevron
              subtitle={[formatDateTime(item.created_at), `${item.item_count} çeşit ürün`, `maliyet ${formatMoney(item.cost_total)}`, item.note].filter(Boolean).join(' · ')}
              onPress={() => router.push({ pathname: '/transfer/[id]', params: { id: String(item.id) } })} />
          </Card>
        )}
        ListEmptyComponent={!items ? (error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />)
          : <EmptyState icon="swap-horizontal-outline" title={branchId ? 'Bu şubenin transferi yok' : 'Henüz transfer yok'} message="Şubeler arasında taşıdığınız ürünler burada listelenir."
            action={multi === false ? { label: 'Şube veya depo ekle', onPress: () => router.push('/branch/new') } : undefined} />}
        ListFooterComponent={<ListFooter hasMore={hasMore} />} />
    </Screen>
  );
}
