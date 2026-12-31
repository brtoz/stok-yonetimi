import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { FlatList } from 'react-native';

import { formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { listSuppliers } from '@/services/suppliers';
import { spacing } from '@/theme';
import { Button, Card, EmptyState, ErrorState, ListRow, Loading, Screen, SearchBar, useDebounced, useQuery } from '@/ui';

export default function SuppliersScreen() {
  const [search, setSearch] = useState('');
  const query = useDebounced(search);
  const { data, error, refresh } = useQuery((db) => listSuppliers(db, query), [query]);
  return (
    <Screen scroll={false} footer={<Button title="Tedarikçi ekle" icon="add" onPress={() => router.push('/supplier/new')} />}>
      <Stack.Screen options={{ title: 'Tedarikçiler' }} />
      <FlatList data={data ?? []} keyExtractor={(s) => String(s.id)} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm }}
        ListHeaderComponent={<SearchBar value={search} onChangeText={setSearch} placeholder="Firma veya yetkili adı" />}
        renderItem={({ item }) => (
          <Card style={{ paddingVertical: spacing.xs }}>
            <ListRow icon="business-outline" title={item.name} subtitle={`${item.last_purchase_day ? `Son alış ${formatDay(item.last_purchase_day)}` : 'Henüz alış yok'}${item.unpaid_total ? `\nÖdenmemiş ${formatMoney(item.unpaid_total)}` : ''}`}
              chevron onPress={() => router.push({ pathname: '/supplier/[id]', params: { id: String(item.id) } })} />
          </Card>
        )}
        ListEmptyComponent={!data ? (error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />)
          : query ? <EmptyState icon="search-outline" title="Tedarikçi bulunamadı" action={{ label: 'Aramayı temizle', onPress: () => setSearch('') }} />
          : <EmptyState icon="business-outline" title="Henüz tedarikçi yok" message="Mal aldığınız firmaları ekleyin; alışlarınızı ve borcunuzu firma bazında görün." />} />
    </Screen>
  );
}
