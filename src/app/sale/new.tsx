import { Stack, useLocalSearchParams } from 'expo-router';

import { resumeSale } from '@/features/drafts/resume';
import { useResume } from '@/features/drafts/useDraft';
import { momentOf } from '@/features/transactions/moment';
import { SaleForm } from '@/features/transactions/SaleForm';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function NewSale() {
  const { productId, draft, ...link } = useLocalSearchParams<{ productId?: string; draft?: string; day?: string; time?: string; branch?: string; method?: string; expected?: string; reference?: string }>();
  const { moment, expected } = momentOf(link);
  const { start, resume, restart } = useResume(draft, resumeSale);
  const { data, error, refresh } = useQuery(async (db) => ({ product: productId ? await getProduct(db, Number(productId)) : null, settings: await getSettings(db) }), [productId]);
  if (!data || !start) return <Screen><Stack.Screen options={{ title: 'Yeni satış' }} />{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  const first = start.round === 0;
  const { activeBranchId, draftScope: scope } = data.settings;
  return <SaleForm key={`${scope}-${start.round}`} initialBranchId={(first && expected?.branchId) || activeBranchId} initial={first && data.product?.is_active ? data.product : undefined}
    initialMoment={first ? moment : undefined} expected={first ? expected : undefined} scope={scope} resumed={start.resumed?.scope === scope ? start.resumed : undefined} onResume={resume} onRestart={restart} />;
}
