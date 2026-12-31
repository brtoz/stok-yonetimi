import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { SaleForm } from '@/features/transactions/SaleForm';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function NewSale() {
  const { productId } = useLocalSearchParams<{ productId?: string }>();
  const [round, setRound] = useState(0);
  const { data, error, refresh } = useQuery(async (db) => ({ product: productId ? await getProduct(db, Number(productId)) : null, branchId: (await getSettings(db)).activeBranchId }), [productId]);
  if (!data) return <Screen><Stack.Screen options={{ title: 'Yeni satış' }} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  return <SaleForm key={round} initialBranchId={data.branchId} initial={round === 0 && data.product?.is_active ? data.product : undefined} onRestart={() => setRound(round + 1)} />;
}
