import { router, Stack, useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';

import { getCustomer, type CustomerDetail } from '@/services/customers';
import { Button, EmptyState, ErrorState, Loading, Notice, Screen, useQuery } from '@/ui';

export const backToCustomer = (id: number) => (router.canGoBack() ? router.back() : router.replace({ pathname: '/customer/[id]', params: { id: String(id) } }));

/** Adresteki müşteriyi yükler. Kayıt ekranları yalnızca arşivde olmayan müşteride açılır. */
export function WithCustomer({ title, children }: { title: string; children: (customer: CustomerDetail) => ReactNode }) {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const { data, error, refresh } = useQuery(async (db) => ({ customer: await getCustomer(db, id) }), [id]);
  const header = <Stack.Screen options={{ title }} />;
  if (!data) return <Screen>{header}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { customer } = data;
  if (!customer) return <Screen>{header}<EmptyState title="Müşteri bulunamadı" action={{ label: 'Veresiye defteri', onPress: () => router.replace('/customers') }} /></Screen>;
  if (!customer.is_active) {
    return <Screen>{header}<Notice tone="warning" icon="archive-outline" text={`${customer.name} arşivde. Kayıt eklemek için önce arşivden çıkarın.`} /><Button title="Müşteriye git" onPress={() => backToCustomer(id)} /></Screen>;
  }
  return <>{header}{children(customer)}</>;
}
