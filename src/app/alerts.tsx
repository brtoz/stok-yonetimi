import { Stack, useRouter } from 'expo-router';
import { FlatList, Pressable, View } from 'react-native';

import { getUnresolvedPosDays } from '@/features/reports/queries';
import { formatDay } from '@/lib/dates';
import { formatQty } from '@/lib/numbers';
import { listProducts, type Product } from '@/services/products';
import { colors, spacing } from '@/theme';
import { Card, EmptyState, ErrorState, IconButton, ListRow, Loading, ProductImage, Screen, StockBadge, Txt, useQuery } from '@/ui';

type Item =
  | { kind: 'heading'; key: string; title: string }
  | { kind: 'product'; key: string; product: Product }
  | { kind: 'pos'; key: string; day: string; count: number };

export default function AlertsScreen() {
  const router = useRouter();
  const { data, error, refresh } = useQuery(async (db): Promise<Item[]> => {
    const out = await listProducts(db, { stock: 'out', limit: -1 });
    const critical = await listProducts(db, { stock: 'critical', limit: -1 });
    const pos = await getUnresolvedPosDays(db);
    const section = (title: string, items: Item[]): Item[] => (items.length ? [{ kind: 'heading', key: title, title: `${title} (${items.length})` }, ...items] : []);
    const product = (p: Product): Item => ({ kind: 'product', key: `p${p.id}`, product: p });
    return [
      ...section('Stokta yok', out.map(product)),
      ...section('Kritik stok', critical.map(product)),
      ...section('Çözülmemiş POS günleri', pos.map((d) => ({ kind: 'pos', key: d.day, ...d }))),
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
          ListEmptyComponent={<EmptyState icon="checkmark-circle-outline" title="Uyarı yok" message="Tükenen, kritik seviyeye inen ürünler ve çözülmemiş POS kayıtları burada görünür." />}
          renderItem={({ item }) => {
            if (item.kind === 'heading') return <Txt variant="heading" accessibilityRole="header" style={{ marginTop: spacing.sm }}>{item.title}</Txt>;
            if (item.kind === 'pos') {
              return (
                <Card style={{ paddingVertical: spacing.xs }}>
                  <ListRow icon="card-outline" iconTone="warning" title={formatDay(item.day)} subtitle={`${item.count} kayıt kontrol bekliyor`} chevron onPress={() => router.push(`/pos/${item.day}`)} />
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
                    <Txt variant="small">Stok {formatQty(product.stock_quantity, product.unit)}{product.minimum_stock > 0 ? ` · En az ${formatQty(product.minimum_stock, product.unit)}` : ''}</Txt>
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
