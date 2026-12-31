import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { PurchaseForm } from '@/features/transactions/PurchaseForm';
import { getProduct } from '@/services/products';
import { ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function NewPurchase() {
  const { productId, supplierId } = useLocalSearchParams<{ productId?: string; supplierId?: string }>();
  const [round, setRound] = useState(0);
  const { data, error, refresh } = useQuery(async (db) => ({ product: productId ? await getProduct(db, Number(productId)) : null }), [productId]);
  if (!data) return <Screen><Stack.Screen options={{ title: 'Yeni alış' }} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  return (
    <PurchaseForm key={round} initial={round === 0 && data.product?.is_active ? data.product : undefined}
      initialSupplierId={supplierId ? Number(supplierId) : undefined} onRestart={() => setRound(round + 1)} />
  );
}
