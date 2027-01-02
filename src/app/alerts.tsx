import { Stack, useRouter } from 'expo-router';
import { FlatList, Pressable, View } from 'react-native';

import { daysLabel, EXPIRY_TONES } from '@/features/batches/labels';
import { getUnresolvedPosDays } from '@/features/reports/queries';
import { formatDay } from '@/lib/dates';
import { formatMoney, formatQty } from '@/lib/numbers';
import { listCustomers, type CustomerRow } from '@/services/customers';
import { getBackupState, type BackupState } from '@/services/backupReminder';
import { listExpiring, type ExpiringBatch, type ExpiryStatus } from '@/services/batches';
import { listProducts, type Product } from '@/services/products';
import { getSettings } from '@/services/settings';
import { colors, spacing } from '@/theme';
import { Badge, Card, EmptyState, ErrorState, IconButton, ListRow, Loading, ProductImage, Screen, StockBadge, Txt, useBranches, useQuery } from '@/ui';

type Item =
  | { kind: 'heading'; key: string; title: string; status?: ExpiryStatus }
  | { kind: 'batch'; key: string; batch: ExpiringBatch }
  | { kind: 'product'; key: string; product: Product }
  | { kind: 'backup'; key: string; alert: NonNullable<BackupState['alert']> }
  | { kind: 'promise'; key: string; customer: CustomerRow }
  | { kind: 'pos'; key: string; day: string; branch_id: number; branch_name: string; count: number };

export default function AlertsScreen() {
  const router = useRouter();
  const multi = useBranches()?.multi ?? false;
  const { data, error, refresh } = useQuery(async (db): Promise<Item[]> => {
    const out = await listProducts(db, { stock: 'out', limit: -1 });
    const critical = await listProducts(db, { stock: 'critical', limit: -1 });
    const pos = await getUnresolvedPosDays(db);
    const expiring = await listExpiring(db);
    const promises = await listCustomers(db, { filter: 'promise', sort: 'oldest' });
    const { alert } = await getBackupState(db, await getSettings(db));
    const section = (title: string, items: Item[], status?: ExpiryStatus): Item[] => (items.length ? [{ kind: 'heading', key: title, title: `${title} (${items.length})`, status }, ...items] : []);
    const batches = (title: string, status: ExpiryStatus) =>
      section(title, expiring.filter((b) => b.status === status).map((batch) => ({ kind: 'batch', key: `b${batch.id}`, batch })), status);
    const product = (p: Product): Item => ({ kind: 'product', key: `p${p.id}`, product: p });
    return [
      ...(alert ? [{ kind: 'backup' as const, key: 'backup', alert }] : []),
      ...batches('Tarihi geçen', 'expired'),
      ...batches('Tarihi bugün dolan', 'today'),
      ...section('Stokta yok', out.map(product)),
      ...section('Kritik stok', critical.map(product)),
      ...batches('Tarihi yaklaşan', 'soon'),
      ...section('Ödeme sözü geçen', promises.map((customer) => ({ kind: 'promise', key: `c${customer.id}`, customer }))),
      ...section('Çözülmemiş POS günleri', pos.map((d) => ({ kind: 'pos', key: `d${d.day}-${d.branch_id}`, ...d }))),
    ];
  });
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Uyarılar' }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : !data ? <Loading /> : (
        <FlatList
          data={data}
          keyExtractor={(i) => i.key}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
          ListEmptyComponent={<EmptyState icon="checkmark-circle-outline" title="Uyarı yok" message="Tükenen, kritik seviyeye inen veya tarihi yaklaşan ürünler, çözülmemiş POS kayıtları, günü geçen ödeme sözleri ve geciken yedek burada görünür." />}
          renderItem={({ item }) => {
            if (item.kind === 'heading') {
              const { status } = item;
              return (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: spacing.sm }}>
                  <Txt variant="heading" accessibilityRole="header" style={{ flex: 1 }}>{item.title}</Txt>
                  {status ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={`${item.title}: listeyi aç`} onPress={() => router.push(`/expiry?status=${status}`)} hitSlop={12}>
                      <Txt variant="strong" color={colors.primary}>Listeyi aç</Txt>
                    </Pressable>
                  ) : null}
                </View>
              );
            }
            if (item.kind === 'batch') {
              const { batch: b } = item;
              return (
                <Card style={{ paddingVertical: spacing.xs }}>
                  <ListRow icon="calendar-outline" iconTone={EXPIRY_TONES[b.status]} title={b.product_name} subtitle={`${formatDay(b.expiry_date!)} · ${formatQty(b.remaining, b.unit)}${multi ? ` · ${b.branch_name}` : ''}`}
                    right={<Badge label={daysLabel(b.days)} tone={EXPIRY_TONES[b.status]} />} onPress={() => router.push(`/product/${b.product_id}`)} />
                </Card>
              );
            }
            if (item.kind === 'backup') {
              return (
                <Card style={{ paddingVertical: spacing.xs }}>
                  <ListRow icon="cloud-offline-outline" iconTone="warning" title={item.alert.title} subtitle={item.alert.subtitle} chevron onPress={() => router.push('/settings/backup')} />
                </Card>
              );
            }
            if (item.kind === 'promise') {
              const { customer: c } = item;
              return (
                <Card style={{ paddingVertical: spacing.xs }}>
                  <ListRow icon="book-outline" iconTone="warning" title={c.name} subtitle={`Ödeme sözü ${formatDay(c.promised_day!)}`} value={formatMoney(c.balance)} chevron onPress={() => router.push({ pathname: '/customer/[id]', params: { id: String(c.id) } })} />
                </Card>
              );
            }
            if (item.kind === 'pos') {
              return (
                <Card style={{ paddingVertical: spacing.xs }}>
                  <ListRow icon="card-outline" iconTone="warning" title={formatDay(item.day)} subtitle={`${multi ? `${item.branch_name} · ` : ''}${item.count} kayıt kontrol bekliyor`} chevron onPress={() => router.push(`/pos/${item.day}?branch=${item.branch_id}`)} />
                </Card>
              );
            }
            const { product } = item;
            return (
              <Card style={{ flexDirection: 'row', alignItems: 'center', padding: spacing.md }}>
                <Pressable accessibilityRole="button" accessibilityLabel={product.name} onPress={() => router.push(`/product/${product.id}`)} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md }}>
                  <ProductImage product={product} size={48} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Txt variant="strong" numberOfLines={2}>{product.name}</Txt>
                    <Txt variant="small">{multi ? 'Toplam stok' : 'Stok'} {formatQty(product.stock_quantity, product.unit)}{product.minimum_stock > 0 ? ` · En az ${formatQty(product.minimum_stock, product.unit)}` : ''}</Txt>
                  </View>
                  <StockBadge product={product} />
                </Pressable>
                <IconButton name="cart-outline" label={`${product.name} için alış kaydet`} color={colors.primary} onPress={() => router.push(`/purchase/new?productId=${product.id}`)} />
              </Card>
            );
          }}
        />
      )}
    </Screen>
  );
}
