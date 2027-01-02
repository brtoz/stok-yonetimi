import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { ListEnd, SALE_TONES, whenLabel } from '@/features/transactions/parts';
import { formatMoney } from '@/lib/numbers';
import { PAYMENT_LABELS, SALE_STATUS_LABELS, type SalePaymentMethod, type SaleStatus } from '@/services/domain';
import { listSales, summarizeSales, type Sale } from '@/services/sales';
import { spacing } from '@/theme';
import { Badge, BranchFilter, Card, Chip, ChipRow, EmptyState, ErrorState, initialRange, Loading, Notice, RangePicker, Screen, SearchBar, Txt, useBranches, useDebounced, useQuery } from '@/ui';

const PAGE = 50;
const STATUSES = Object.keys(SALE_STATUS_LABELS) as SaleStatus[];

/** `?mode=return`: iade edilecek satış seçilir, dokununca doğrudan iade ekranı açılır. */
export default function SaleHistory() {
  const params = useLocalSearchParams<{ mode?: string; branch?: string }>();
  const returning = params.mode === 'return';
  const [branchId, setBranchId] = useState<number | null>(Number(params.branch) || null);
  const multi = useBranches()?.multi;
  const [range, setRange] = useState(() => initialRange('month'));
  const [status, setStatus] = useState<SaleStatus | 'credit' | undefined>();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const query = useDebounced(search.trim());
  const filter = { range: range.range, status: status === 'credit' ? undefined : status, credit: status === 'credit', search: query, returnable: returning, branchId: branchId ?? undefined };
  const { data, error, loading, refresh } = useQuery(
    async (db) => ({ sales: await listSales(db, { ...filter, limit }), summary: await summarizeSales(db, filter) }), [filter, limit]);

  const header = (
    <View style={styles.header}>
      {returning ? <Notice text="İade alınacak satışa dokunun. Müşteri, ürün adı, barkod, işlem veya POS slip numarasıyla arayabilirsiniz." /> : null}
      <SearchBar value={search} onChangeText={setSearch} placeholder="Müşteri, ürün, barkod veya numara" />
      <RangePicker value={range} onChange={setRange} />
      <BranchFilter value={branchId} onChange={setBranchId} />
      {returning ? null : (
        <ChipRow>
          <Chip label="Tümü" selected={!status} onPress={() => setStatus(undefined)} />
          <Chip label="Veresiye" selected={status === 'credit'} onPress={() => setStatus('credit')} />
          {STATUSES.map((s) => <Chip key={s} label={SALE_STATUS_LABELS[s]} selected={status === s} onPress={() => setStatus(s)} />)}
        </ChipRow>
      )}
      {data && data.summary.count > 0 ? (
        <View style={styles.summary}><Txt variant="small">{data.summary.count} satış</Txt><Txt variant="strong">Net {formatMoney(data.summary.total)}</Txt></View>
      ) : null}
    </View>
  );
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: returning ? 'İade için satış seçin' : 'Satış geçmişi' }} />
      <FlatList data={data?.sales ?? []} keyExtractor={(s) => String(s.id)} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}
        ListHeaderComponent={header}
        renderItem={({ item }) => <SaleRow sale={item} showBranch={!!multi} onPress={() => router.push(returning ? `/sale/return/${item.id}` : `/sale/${item.id}`)} />}
        ListEmptyComponent={error && !data ? <ErrorState message={error} onRetry={() => void refresh()} /> : loading ? <Loading />
          : <EmptyState icon="receipt-outline" title="Satış bulunamadı" message="Tarih aralığını genişletin veya aramayı değiştirin." />}
        ListFooterComponent={data ? <ListEnd shown={data.sales.length} total={data.summary.count} onMore={() => setLimit(limit + PAGE)} /> : undefined} />
    </Screen>
  );
}

function SaleRow({ sale, showBranch, onPress }: { sale: Sale; showBranch: boolean; onPress: () => void }) {
  const methods = sale.payment_methods.split(',').filter(Boolean).map((m) => PAYMENT_LABELS[m as SalePaymentMethod]).join(' + ');
  return (
    <Card onPress={onPress} accessibilityLabel={`${sale.customer_name ? `${sale.customer_name}, ` : ''}${sale.item_names}, ${methods ? `${methods}, ` : ''}${sale.transaction_number}, ${formatMoney(sale.total_amount)}, ${SALE_STATUS_LABELS[sale.status]}`} style={styles.card}>
      <View style={styles.row}>
        <Txt variant="strong" numberOfLines={1} style={styles.flex}>{sale.item_names}</Txt>
        <Txt variant="strong" style={sale.status === 'cancelled' && styles.struck}>{formatMoney(sale.total_amount)}</Txt>
      </View>
      <View style={styles.row}>
        <Txt variant="small" style={styles.flex}>{sale.customer_name ? `${sale.customer_name} · ` : ''}{whenLabel(sale.sale_at)}{methods ? ` · ${methods}` : ''}{'\n'}{sale.transaction_number}{showBranch ? ` · ${sale.branch_name}` : ''}{sale.returned_amount > 0 ? ` · İade ${formatMoney(sale.returned_amount)}` : ''}</Txt>
        {sale.status === 'completed' ? null : <Badge label={SALE_STATUS_LABELS[sale.status]} tone={SALE_TONES[sale.status]} />}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, gap: spacing.sm, flexGrow: 1 },
  header: { gap: spacing.md, marginBottom: spacing.xs },
  summary: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  card: { padding: 14, gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  struck: { textDecorationLine: 'line-through', opacity: 0.6 },
});
