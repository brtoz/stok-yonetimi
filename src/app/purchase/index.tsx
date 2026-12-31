import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';

import { ListEnd, PAYMENT_TONES } from '@/features/transactions/parts';
import { listPurchaseLines, type PurchaseLineRow } from '@/features/transactions/queries';
import { formatDay } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import { listPurchases, PAYMENT_STATE_LABELS, paymentState, summarizePurchases, type Purchase } from '@/services/purchases';
import { getSupplier, listSuppliers } from '@/services/suppliers';
import { colors, spacing } from '@/theme';
import { Badge, BranchFilter, Card, EmptyState, ErrorState, initialRange, Loading, RangePicker, Screen, SelectField, Txt, useBranches, useQuery } from '@/ui';

const PAGE = 50;

export default function PurchaseHistory() {
  const params = useLocalSearchParams<{ supplierId?: string; branch?: string }>();
  const [branchId, setBranchId] = useState<number | null>(Number(params.branch) || null);
  const multi = useBranches()?.multi;
  const [supplierId, setSupplierId] = useState<number | null>(params.supplierId ? Number(params.supplierId) : null);
  const [range, setRange] = useState(() => initialRange(params.supplierId ? 'year' : 'month'));
  const [limit, setLimit] = useState(PAGE);
  const filter = { range: range.range, supplierId: supplierId ?? undefined, branchId: branchId ?? undefined };
  const { data, error, loading, refresh } = useQuery(async (db) => {
    const purchases = await listPurchases(db, { ...filter, limit });
    const lines = await listPurchaseLines(db, purchases.map((p) => p.id));
    return { purchases, lines, summary: await summarizePurchases(db, filter) };
  }, [filter, limit]);
  const suppliers = useQuery(async (db) => {
    const active = await listSuppliers(db);
    // Arşivlenmiş firmanın geçmişine tedarikçi ekranından gelinmiş olabilir.
    const extra = supplierId && !active.some((s) => s.id === supplierId) ? await getSupplier(db, supplierId) : null;
    return extra ? [...active, extra] : active;
  }, [supplierId]);

  const header = (
    <View style={styles.header}>
      <SelectField value={supplierId} searchable placeholder="Tedarikçi" options={[{ value: null, label: 'Tüm tedarikçiler' }, ...(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))]} onChange={setSupplierId} />
      <RangePicker value={range} onChange={setRange} />
      <BranchFilter value={branchId} onChange={setBranchId} />
      {data && data.summary.count > 0 ? (
        <View style={styles.row}>
          <Txt variant="small" style={styles.flex}>{data.summary.count} alış{data.summary.unpaid > 0 ? ` · Kalan borç ${formatMoney(data.summary.unpaid)}` : ''}</Txt>
          <Txt variant="strong">Toplam {formatMoney(data.summary.total)}</Txt>
        </View>
      ) : null}
    </View>
  );
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Alış geçmişi' }} />
      <FlatList data={data?.purchases ?? []} keyExtractor={(p) => String(p.id)} contentContainerStyle={styles.list} ListHeaderComponent={header}
        renderItem={({ item }) => <PurchaseRow purchase={item} showBranch={!!multi} lines={data?.lines.filter((l) => l.purchase_id === item.id) ?? []} />}
        ListEmptyComponent={error && !data ? <ErrorState message={error} onRetry={() => void refresh()} /> : loading ? <Loading />
          : <EmptyState icon="bag-outline" title="Alış bulunamadı" message="Bu aralıkta kayıtlı alış yok." action={{ label: 'Yeni alış', onPress: () => router.push(supplierId ? { pathname: '/purchase/new', params: { supplierId } } : '/purchase/new') }} />}
        ListFooterComponent={data ? <ListEnd shown={data.purchases.length} total={data.summary.count} onMore={() => setLimit(limit + PAGE)} /> : undefined} />
    </Screen>
  );
}

function PurchaseRow({ purchase, showBranch, lines }: { purchase: Purchase; showBranch: boolean; lines: PurchaseLineRow[] }) {
  const state = paymentState(purchase);
  const cancelled = purchase.status === 'cancelled';
  return (
    <Card style={styles.card} onPress={() => router.push(`/purchase/${purchase.id}`)} accessibilityLabel={`${purchase.supplier_name ?? 'Tedarikçisiz'} alışı, ${formatMoney(purchase.total_amount)}`}>
      <View style={styles.row}>
        <Txt variant="strong" numberOfLines={1} style={styles.flex}>{purchase.supplier_name ?? 'Tedarikçi belirtilmedi'}</Txt>
        <Txt variant="strong" style={cancelled && styles.struck}>{formatMoney(purchase.total_amount)}</Txt>
      </View>
      <View style={styles.row}>
        <Txt variant="small" style={styles.flex}>{formatDay(purchase.purchase_day)}{showBranch ? ` · ${purchase.branch_name}` : ''}{purchase.invoice_number ? ` · Fatura ${purchase.invoice_number}` : ''}</Txt>
        <Badge label={cancelled ? 'İptal edildi' : PAYMENT_STATE_LABELS[state]} tone={cancelled ? 'neutral' : PAYMENT_TONES[state]} />
      </View>
      {lines.slice(0, 3).map((l, i) => <Txt key={i} variant="small" color={colors.text} numberOfLines={1}>{l.product_name} · {formatQty(l.quantity, l.unit)} × {formatMoney(l.unit_price)}</Txt>)}
      {lines.length > 3 ? <Txt variant="small">ve {lines.length - 3} ürün daha</Txt> : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  list: { padding: spacing.lg, gap: spacing.sm, flexGrow: 1 },
  header: { gap: spacing.md, marginBottom: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  card: { padding: 14, gap: 4 },
  struck: { textDecorationLine: 'line-through', opacity: 0.6 },
});
