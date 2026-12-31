import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { FlatList } from 'react-native';

import { CategorySheet } from '@/features/catalog/CategorySheet';
import { listCategories } from '@/services/categories';
import { spacing } from '@/theme';
import { Badge, Button, Card, EmptyState, ErrorState, ListRow, Loading, Screen, useQuery } from '@/ui';

export default function CategoriesScreen() {
  const [adding, setAdding] = useState(false);
  const { data, error, refresh } = useQuery((db) => listCategories(db));
  return (
    <Screen scroll={false} footer={<Button title="Kategori ekle" icon="add" onPress={() => setAdding(true)} />}>
      <Stack.Screen options={{ title: 'Kategoriler' }} />
      <FlatList data={data ?? []} keyExtractor={(c) => String(c.id)} contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        renderItem={({ item }) => (
          <Card style={{ paddingVertical: spacing.xs }}>
            <ListRow icon={item.icon} iconColor={item.color} title={item.name} subtitle={`${item.product_count} ürün${item.group_count ? ` · ${item.group_count} grup` : ''}`}
              right={item.is_active ? undefined : <Badge label="Pasif" />} chevron onPress={() => router.push({ pathname: '/category/[id]', params: { id: String(item.id) } })} />
          </Card>
        )}
        ListEmptyComponent={data ? <EmptyState icon="folder-outline" title="Henüz kategori yok" message="Ürünlerinizi düzenlemek için ilk kategorinizi ekleyin." />
          : error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />} />
      <CategorySheet visible={adding} onClose={() => setAdding(false)} />
    </Screen>
  );
}
