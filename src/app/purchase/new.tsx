import { Stack, useLocalSearchParams } from 'expo-router';

import { resumePurchase } from '@/features/drafts/resume';
import { useResume } from '@/features/drafts/useDraft';
import { PurchaseForm } from '@/features/transactions/PurchaseForm';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function NewPurchase() {
  const { productId, supplierId, draft } = useLocalSearchParams<{ productId?: string; supplierId?: string; draft?: string }>();
  const { start, resume, restart } = useResume(draft, resumePurchase);
  const { data, error, refresh } = useQuery(async (db) => ({ product: productId ? await getProduct(db, Number(productId)) : null, settings: await getSettings(db) }), [productId]);
  if (!data || !start) return <Screen><Stack.Screen options={{ title: 'Yeni alış' }} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const { purchaseVat, draftScope: scope } = data.settings;
  return (
    <PurchaseForm key={`${scope}-${start.round}`} initialVatMode={purchaseVat} initial={start.round === 0 && data.product?.is_active ? data.product : undefined}
      initialSupplierId={supplierId ? Number(supplierId) : undefined} scope={scope} resumed={start.resumed?.scope === scope ? start.resumed : undefined} onResume={resume} onRestart={restart} />
  );
}
