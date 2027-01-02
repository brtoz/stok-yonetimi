import { router, Stack, useLocalSearchParams } from 'expo-router';

import { CustomerForm } from '@/features/customers/CustomerForm';

/** `?opening=1`: kâğıt defterden art arda borç aktarma */
export default function NewCustomerScreen() {
  const opening = useLocalSearchParams<{ opening?: string }>().opening === '1';
  return (
    <>
      <Stack.Screen options={{ title: opening ? 'Defterden borç aktar' : 'Yeni müşteri' }} />
      <CustomerForm opening={opening} onSaved={(id) => (opening ? router.replace('/customers') : router.replace({ pathname: '/customer/[id]', params: { id: String(id) } }))} />
    </>
  );
}
