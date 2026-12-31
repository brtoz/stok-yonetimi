import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList } from 'react-native';

import { dayEndBranch } from '@/features/reports/dayEnd';
import { getBranchLabel } from '@/features/reports/queries';
import { formatDateTime, formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { listClosings } from '@/services/dayEnd';
import { spacing } from '@/theme';
import { Button, Card, EmptyState, ErrorState, ListRow, Loading, Screen, useQuery } from '@/ui';

const PAGE = 30;

export default function ArchiveScreen() {
  const router = useRouter();
  const [limit, setLimit] = useState(PAGE);
  // Bir fazlası istenir: devamı olup olmadığı böyle anlaşılır.
  const { data, error, refresh } = useQuery(async (db) => ({ rows: await listClosings(db, limit + 1), multi: (await getBranchLabel(db)) !== undefined }), [limit]);
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Gün sonu arşivi' }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : !data ? <Loading /> : (
        <FlatList
          data={data.rows.slice(0, limit)}
          keyExtractor={(c) => String(c.id)}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
          renderItem={({ item }) => (
            <Card style={{ paddingVertical: spacing.xs }}>
              <ListRow icon="archive-outline" title={formatDay(item.day)} value={formatMoney(item.data.summary.netSales)} chevron onPress={() => router.push(`/day-end/${item.id}`)}
                subtitle={[dayEndBranch(item.data, data.multi), `Revizyon ${item.revision}`, formatDateTime(item.created_at), item.note].filter(Boolean).join(' · ')} />
            </Card>
          )}
          ListEmptyComponent={<EmptyState icon="archive-outline" title="Arşiv boş" message="Gün sonu raporunu arşivlediğinizde burada listelenir." action={{ label: 'Gün sonu raporu', onPress: () => router.push('/day-end') }} />}
          ListFooterComponent={data.rows.length > limit ? <Button kind="secondary" title="Daha fazla göster" onPress={() => setLimit(limit + PAGE)} /> : undefined}
        />
      )}
    </Screen>
  );
}
