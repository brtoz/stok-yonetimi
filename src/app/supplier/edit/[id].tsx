import { router, Stack, useLocalSearchParams } from 'expo-router';

import { SupplierForm } from '@/features/suppliers/SupplierForm';
import { getSupplier } from '@/services/suppliers';
import { EmptyState, ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function EditSupplierScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { data, error, loading, refresh } = useQuery((db) => getSupplier(db, id), [id]);
  return (
    <>
      <Stack.Screen options={{ title: 'Tedarikçiyi düzenle' }} />
      {data ? (
        <SupplierForm key={id} supplier={data} onSaved={() => (router.canGoBack() ? router.back() : router.replace({ pathname: '/supplier/[id]', params: { id: String(id) } }))} />
      ) : (
        <Screen>{error ? <ErrorState message={error} onRetry={refresh} /> : loading ? <Loading />
          : <EmptyState title="Tedarikçi bulunamadı" action={{ label: 'Tedarikçilere dön', onPress: () => router.replace('/suppliers') }} />}</Screen>
      )}
    </>
  );
}
