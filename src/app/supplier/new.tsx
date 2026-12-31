import { router, Stack, useLocalSearchParams } from 'expo-router';

import { SupplierForm } from '@/features/suppliers/SupplierForm';

export default function NewSupplierScreen() {
  // Alış formundan gelindiyse kayıttan sonra o forma dönülür.
  const { back } = useLocalSearchParams<{ back?: string }>();
  return (
    <>
      <Stack.Screen options={{ title: 'Yeni tedarikçi' }} />
      <SupplierForm onSaved={(id) => (back && router.canGoBack() ? router.back() : router.replace({ pathname: '/supplier/[id]', params: { id: String(id) } }))} />
    </>
  );
}
