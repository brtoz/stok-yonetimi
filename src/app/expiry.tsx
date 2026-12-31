import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { daysLabel, EXPIRY_TONES } from '@/features/batches/labels';
import { useWasteBatch } from '@/features/batches/useWasteBatch';
import { formatDay } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import { withAccountingCost } from '@/services/analysis';
import { listExpiring, type ExpiringBatch } from '@/services/batches';
import { colors, spacing } from '@/theme';
import { Badge, BranchFilter, Button, Card, Chip, ChipRow, EmptyState, ErrorState, InfoRow, Loading, Screen, Txt, useBranches, useQuery } from '@/ui';

type Status = 'all' | 'expired' | 'today' | 'soon';
type Horizon = 'alert' | '7' | '30' | '90';
const STATUSES: { value: Status; label: string; empty: string }[] = [
  { value: 'all', label: 'Tümü', empty: 'Tarihi geçen veya yaklaşan ürün yok' },
  { value: 'expired', label: 'Tarihi geçen', empty: 'Tarihi geçen ürün yok' },
  { value: 'today', label: 'Bugün dolan', empty: 'Tarihi bugün dolan ürün yok' },
  { value: 'soon', label: 'Yaklaşan', empty: 'Bu sürede tarihi dolacak ürün yok' },
];
const HORIZONS: { value: Horizon; label: string }[] = [{ value: 'alert', label: 'Uyarı süresinde' }, { value: '7', label: '7 gün' }, { value: '30', label: '30 gün' }, { value: '90', label: '90 gün' }];
/** Seçilen ufukta, uyarı süresi henüz başlamamış partiler de "yaklaşan" sayılır. */
const group = (b: ExpiringBatch): Status => (b.days < 0 ? 'expired' : b.days === 0 ? 'today' : 'soon');

export default function ExpiryScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ status?: string }>();
  const [status, setStatus] = useState<Status>(STATUSES.find((s) => s.value === params.status)?.value ?? 'all');
  const [horizon, setHorizon] = useState<Horizon>('alert');
  const [branchId, setBranchId] = useState<number | null>(null);
  const multi = useBranches()?.multi ?? false;
  const { busyId, waste } = useWasteBatch();
  const { data, error, refresh } = useQuery(async (db) => withAccountingCost(db, await listExpiring(db, { branchId: branchId ?? undefined, withinDays: horizon === 'alert' ? undefined : Number(horizon) })), [branchId, horizon]);

  const rows = data?.filter((b) => status === 'all' || group(b) === status) ?? [];
  const count = (s: Status) => (s === 'all' ? data!.length : data!.filter((b) => group(b) === s).length);
  const current = STATUSES.find((s) => s.value === status)!;

  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Son kullanma tarihleri' }} />
      {error && !data ? <ErrorState message={error} onRetry={() => void refresh()} /> : !data ? <Loading /> : (
        <FlatList
          data={rows}
          keyExtractor={(b) => String(b.id)}
          contentContainerStyle={styles.list}
          ListHeaderComponent={(
            <View style={styles.header}>
              <ChipRow>{STATUSES.map((s) => <Chip key={s.value} label={`${s.label} (${count(s.value)})`} selected={s.value === status} onPress={() => setStatus(s.value)} />)}</ChipRow>
              {status === 'all' || status === 'soon' ? <ChipRow>{HORIZONS.map((h) => <Chip key={h.value} label={h.label} selected={h.value === horizon} onPress={() => setHorizon(h.value)} />)}</ChipRow> : null}
              <BranchFilter value={branchId} onChange={setBranchId} />
              {rows.length ? (
                <Card style={{ gap: 2 }}>
                  <InfoRow label="Parti sayısı" value={String(rows.length)} />
                  <InfoRow strong label={status === 'expired' ? 'Tarihi geçen malın maliyeti' : 'Risk altındaki maliyet'} value={formatMoney(rows.reduce((sum, b) => sum + b.cost, 0))} color={colors.danger} />
                </Card>
              ) : null}
            </View>
          )}
          ListEmptyComponent={<EmptyState icon="checkmark-circle-outline" title={current.empty} message="Tarihi izlemek için ürün formunda SKT takibini açın, alışta son kullanma tarihini yazın." />}
          renderItem={({ item: b }) => (
            <Card>
              <Pressable accessibilityRole="button" accessibilityLabel={`${b.product_name}, ${daysLabel(b.days)}: ürünü aç`} onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(b.product_id) } })} style={({ pressed }) => [styles.top, pressed && { opacity: 0.6 }]}>
                <View style={styles.flex}>
                  <Txt variant="strong" numberOfLines={2}>{b.product_name}</Txt>
                  <Txt variant="small">{formatDay(b.expiry_date!)}{b.batch_number ? ` · Parti no ${b.batch_number}` : ''}</Txt>
                  {multi ? <Txt variant="small">{b.branch_name}</Txt> : null}
                </View>
                <Badge label={daysLabel(b.days)} tone={EXPIRY_TONES[b.status]} />
              </Pressable>
              <View style={styles.bottom}>
                <View style={styles.flex}>
                  <Txt variant="strong">{formatQty(b.remaining, b.unit)}</Txt>
                  <Txt variant="small">Maliyet {formatMoney(b.cost)}</Txt>
                </View>
                <Button kind="danger" icon="trash-outline" title="Fireye ayır" loading={busyId === b.id} disabled={busyId !== null} onPress={() => void waste(b)} />
              </View>
            </Card>
          )}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2 },
  list: { padding: spacing.lg, gap: spacing.sm },
  header: { gap: spacing.md, marginBottom: spacing.xs },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, minHeight: 44 },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
