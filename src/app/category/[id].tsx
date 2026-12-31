import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, View } from 'react-native';

import { CategorySheet } from '@/features/catalog/CategorySheet';
import { DeleteCategorySheet } from '@/features/catalog/DeleteCategorySheet';
import { ListFooter } from '@/features/stock/ListFooter';
import { usePaged } from '@/features/stock/usePaged';
import { getCategory, listCategories, type Category } from '@/services/categories';
import { listProducts } from '@/services/products';
import { spacing } from '@/theme';
import { Badge, Button, Card, EmptyState, ErrorState, ListRow, Loading, ProductRow, Screen, Section, Txt, useQuery } from '@/ui';

export default function CategoryScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const [editing, setEditing] = useState(false);
  const [group, setGroup] = useState<Category | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const { data, error, refresh } = useQuery(async (db) => ({ category: await getCategory(db, id), groups: await listCategories(db, id) }), [id]);
  const { items, error: productError, refresh: refreshProducts, hasMore, loadMore } = usePaged((db, limit) => listProducts(db, { categoryId: id, limit }), [id]);

  const category = data?.category;
  const title = <Stack.Screen options={{ title: category?.name ?? 'Kategori' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />}</Screen>;
  if (!category || category.parent_id !== null) {
    return <Screen>{title}<EmptyState title="Kategori bulunamadı" action={{ label: 'Kategorilere dön', onPress: () => router.replace('/categories') }} /></Screen>;
  }
  const afterDelete = () => {
    const wasCategory = deleting?.id === category.id;
    setDeleting(null);
    if (!wasCategory) return;
    if (router.canGoBack()) router.back(); else router.replace('/categories');
  };

  return (
    <Screen scroll={false}>
      {title}
      <FlatList data={items ?? []} keyExtractor={(p) => String(p.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }} onEndReached={loadMore} onEndReachedThreshold={0.6}
        ListHeaderComponent={
          <View style={{ gap: spacing.lg, paddingBottom: spacing.xs }}>
            <Card>
              <ListRow icon={category.icon} iconColor={category.color} title={category.name} subtitle={category.description ?? `${category.product_count} ürün`} right={category.is_active ? undefined : <Badge label="Pasif" />} />
              <View style={{ flexDirection: 'row', gap: spacing.sm }}>
                <Button kind="secondary" title="Düzenle" icon="create-outline" onPress={() => setEditing(true)} style={{ flex: 1 }} />
                <Button kind="danger" title="Sil" icon="trash-outline" onPress={() => setDeleting(category)} style={{ flex: 1 }} />
              </View>
            </Card>
            <Section title="Ürün grupları" action={{ label: 'Grup ekle', onPress: () => setGroup('new') }}>
              <Card style={{ paddingVertical: spacing.xs, gap: 0 }}>
                {data.groups.length ? data.groups.map((g) => (
                  <ListRow key={g.id} icon={g.icon} iconColor={g.color} title={g.name} subtitle={`${g.product_count} ürün`} right={g.is_active ? undefined : <Badge label="Pasif" />} chevron onPress={() => setGroup(g)} />
                )) : <Txt variant="small" style={{ paddingVertical: spacing.md }}>Bu kategoride grup yok. Gruplar isteğe bağlıdır.</Txt>}
              </Card>
            </Section>
            <Txt variant="heading" accessibilityRole="header">Ürünler ({category.product_count})</Txt>
          </View>
        }
        renderItem={({ item }) => <Card style={{ paddingVertical: 0 }}><ProductRow product={item} onPress={() => router.push({ pathname: '/product/[id]', params: { id: String(item.id) } })} /></Card>}
        ListEmptyComponent={items ? <Card><Txt variant="small">Bu kategoride ürün yok. Ürün eklerken bu kategoriyi seçebilirsiniz.</Txt></Card>
          : productError ? <ErrorState message={productError} onRetry={refreshProducts} /> : <Loading />}
        ListFooterComponent={<ListFooter hasMore={hasMore} />} />
      <CategorySheet visible={editing} onClose={() => setEditing(false)} category={category} />
      <CategorySheet visible={group !== null} onClose={() => setGroup(null)} parent={category} category={group === 'new' ? null : group}
        onDelete={() => { if (group && group !== 'new') setDeleting(group); setGroup(null); }} />
      <DeleteCategorySheet category={deleting} onClose={() => setDeleting(null)} onDeleted={afterDelete} />
    </Screen>
  );
}
