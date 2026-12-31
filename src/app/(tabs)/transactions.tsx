import { router, type Href } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { whenLabel } from '@/features/transactions/parts';
import { listRecentOperations, type Operation, type OperationKind } from '@/features/transactions/queries';
import { formatMoney, formatQty } from '@/lib/numbers';
import { colors, radius, spacing, toneColors, type Tone } from '@/theme';
import { Button, Card, EmptyState, ErrorState, Icon, ListRow, Loading, Screen, Section, Txt, useQuery, type IconName } from '@/ui';

const RECENT = 15;
const ACTIONS: { label: string; icon: IconName; tone: Tone; href: Href }[] = [
  { label: 'Stok girişi', icon: 'arrow-down-circle-outline', tone: 'success', href: '/stock/adjust?type=manual_in' },
  { label: 'Stok çıkışı', icon: 'arrow-up-circle-outline', tone: 'warning', href: '/stock/adjust?type=manual_out' },
  { label: 'Stok sayımı', icon: 'clipboard-outline', tone: 'primary', href: '/stock/count' },
  { label: 'İade al', icon: 'return-down-back-outline', tone: 'danger', href: '/sale?mode=return' },
];
const HISTORY: { label: string; icon: IconName; href: Href }[] = [
  { label: 'Satış geçmişi', icon: 'receipt-outline', href: '/sale' },
  { label: 'Alış geçmişi', icon: 'bag-outline', href: '/purchase' },
  { label: 'Stok hareketleri', icon: 'swap-vertical-outline', href: '/stock/movements' },
  { label: 'Sayım geçmişi', icon: 'clipboard-outline', href: '/stock/counts' },
];
const KINDS: Record<OperationKind, { label: string; icon: IconName; tone: Tone; href: (id: number) => Href }> = {
  sale: { label: 'Satış', icon: 'cart-outline', tone: 'primary', href: (id) => `/sale/${id}` },
  sale_cancel: { label: 'Satış iptali', icon: 'close-circle-outline', tone: 'danger', href: (id) => `/sale/${id}` },
  return: { label: 'İade', icon: 'return-down-back-outline', tone: 'danger', href: (id) => `/sale/${id}` },
  purchase: { label: 'Alış', icon: 'bag-add-outline', tone: 'success', href: (id) => `/purchase/${id}` },
  purchase_cancel: { label: 'Alış iptali', icon: 'close-circle-outline', tone: 'danger', href: (id) => `/purchase/${id}` },
  stock: { label: 'Stok düzeltme', icon: 'swap-vertical-outline', tone: 'neutral', href: (id) => `/stock/movements?productId=${id}` },
  count: { label: 'Stok sayımı', icon: 'clipboard-outline', tone: 'neutral', href: (id) => `/stock/counts/${id}` },
};
const valueOf = (o: Operation) =>
  o.kind === 'count' ? `${o.amount} ürün` : o.kind === 'stock' ? `${o.amount > 0 ? '+' : ''}${formatQty(o.amount, o.unit ?? undefined)}` : formatMoney(o.amount);

export default function Transactions() {
  const { data, error, refresh } = useQuery((db) => listRecentOperations(db, RECENT));
  return (
    <Screen topInset>
      <Txt variant="title" accessibilityRole="header">İşlemler</Txt>
      <View style={styles.row}>
        <Button title="Satış yap" icon="cart" onPress={() => router.push('/sale/new')} style={styles.main} />
        <Button kind="secondary" title="Alış yap" icon="bag-add" onPress={() => router.push('/purchase/new')} style={styles.main} />
      </View>
      <View style={styles.grid}>
        {ACTIONS.map((a) => (
          <Card key={a.label} style={styles.action} onPress={() => router.push(a.href)} accessibilityLabel={a.label}>
            <View style={[styles.icon, { backgroundColor: toneColors[a.tone].bg }]}><Icon name={a.icon} color={toneColors[a.tone].fg} /></View>
            <Txt variant="strong" style={styles.flex}>{a.label}</Txt>
          </Card>
        ))}
      </View>
      <Section title="Geçmiş">
        <Card style={styles.list}>{HISTORY.map((h) => <ListRow key={h.label} icon={h.icon} title={h.label} chevron onPress={() => router.push(h.href)} />)}</Card>
      </Section>
      <Section title="Son işlemler">
        <Card style={styles.list}>
          {!data ? (error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />)
            : data.length === 0 ? <EmptyState icon="swap-horizontal-outline" title="Henüz işlem yok" message="Satış, alış ve stok kayıtları burada görünür." />
              : data.map((o, i) => {
                const kind = KINDS[o.kind];
                return <ListRow key={`${o.kind}-${o.ref_id}-${o.at}-${i}`} icon={kind.icon} iconTone={kind.tone} title={kind.label} subtitle={[whenLabel(o.at), o.detail].filter(Boolean).join(' · ')} value={valueOf(o)} onPress={() => router.push(kind.href(o.ref_id))} />;
              })}
        </Card>
        {data?.length === RECENT ? <Txt variant="small" color={colors.textMuted} style={styles.note}>Son {RECENT} işlem gösteriliyor; tamamı için geçmiş listelerini açın.</Txt> : null}
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: spacing.md },
  main: { flex: 1, minHeight: 60 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  action: { flexGrow: 1, flexBasis: '45%', flexDirection: 'row', alignItems: 'center', padding: spacing.md, gap: 10 },
  icon: { width: 40, height: 40, borderRadius: radius.sm + 2, alignItems: 'center', justifyContent: 'center' },
  list: { paddingVertical: spacing.xs, gap: 0 },
  note: { textAlign: 'center' },
});
