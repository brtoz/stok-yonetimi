import { Stack, useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { listPosDays, type PosDay } from '@/features/pos/service';
import { formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { colors, spacing, type Tone } from '@/theme';
import { Badge, BranchFilter, Button, Card, EmptyState, ErrorState, Loading, Screen, Txt, useBranches, useQuery } from '@/ui';

const PAGE = 20;

function dayStatus(day: PosDay): { label: string; tone: Tone } {
  if (day.unresolved) return { label: `${day.unresolved} kayıt bekliyor`, tone: 'warning' };
  if (!day.difference) return { label: day.hasTransactions ? 'Tamamlandı' : 'Toplam tutuyor', tone: 'success' };
  return day.explained ? { label: 'Fark açıklandı', tone: 'neutral' } : { label: 'Fark var', tone: 'danger' };
}

export default function PosDays() {
  const router = useRouter();
  const [branchId, setBranchId] = useState<number | null>(null);
  const multi = useBranches()?.multi;
  const query = branchId ? `?branch=${branchId}` as const : '';
  const [limit, setLimit] = useState(PAGE);
  const { data, error, loading, refresh } = useQuery((db) => listPosDays(db, limit, branchId ?? undefined), [limit, branchId]);
  return (
    <Screen scroll={false} footer={data?.days.length ? (
      <View style={styles.actions}>
        <Button kind="secondary" icon="create-outline" title="Elle gir" onPress={() => router.push(`/pos/manual${query}`)} style={styles.flex} />
        <Button icon="document-attach-outline" title="Dosya aktar" onPress={() => router.push(`/pos/import${query}`)} style={styles.flex} />
      </View>
    ) : undefined}>
      <Stack.Screen options={{ title: 'POS / kasa eşleştirme' }} />
      {loading && !data ? <Loading /> : error && !data ? <ErrorState message={error} onRetry={() => void refresh()} /> : (
        <FlatList data={data?.days} keyExtractor={(d) => `${d.day}-${d.branchId}`} contentContainerStyle={styles.list}
          onEndReached={() => { if (data?.hasMore && data.days.length >= limit) setLimit(limit + PAGE); }}
          ListHeaderComponent={multi ? <BranchFilter value={branchId} onChange={(id) => { setBranchId(id); setLimit(PAGE); }} /> : undefined}
          ListFooterComponent={data?.hasMore ? <Loading /> : undefined}
          ListEmptyComponent={(
            <View>
              <EmptyState icon="git-compare-outline" title={branchId ? 'Bu şubenin raporu yok' : 'Henüz rapor yok'}
                message="POS cihazının veya kasanın raporunu ekleyin; satışlarınızla karşılaştırıp farkları gösterelim." />
              <View style={styles.emptyActions}>
                <Button icon="document-attach-outline" title="Excel veya CSV aktar" onPress={() => router.push(`/pos/import${query}`)} />
                <Button kind="secondary" icon="create-outline" title="Toplamları elle gir" onPress={() => router.push(`/pos/manual${query}`)} />
              </View>
            </View>
          )}
          renderItem={({ item }) => {
            const status = dayStatus(item);
            return (
              <Card onPress={() => router.push(`/pos/${item.day}?branch=${item.branchId}`)} accessibilityLabel={`${formatDay(item.day)}${multi ? `, ${item.branchName}` : ''}, ${status.label}, fark ${formatMoney(item.difference)}`}>
                <View style={styles.row}>
                  <View style={styles.flex}>
                    <Txt variant="heading">{formatDay(item.day)}</Txt>
                    {multi ? <Txt variant="small">{item.branchName}</Txt> : null}
                  </View>
                  <Badge {...status} />
                </View>
                <View style={styles.row}>
                  <Amount label={item.coversAll ? 'Rapor' : 'POS (kart)'} value={item.posTotal} />
                  <Amount label="Uygulama" value={item.appTotal} />
                  <Amount label="Fark" value={item.difference} color={item.difference ? colors.danger : colors.text} />
                </View>
              </Card>
            );
          }} />
      )}
    </Screen>
  );
}

const Amount = ({ label, value, color }: { label: string; value: number; color?: string }) => (
  <View style={styles.flex}>
    <Txt variant="small">{label}</Txt>
    <Txt variant="strong" color={color} numberOfLines={1} adjustsFontSizeToFit>{formatMoney(value)}</Txt>
  </View>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, gap: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  actions: { flexDirection: 'row', gap: spacing.sm },
  emptyActions: { gap: spacing.sm },
});
