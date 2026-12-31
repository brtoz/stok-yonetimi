import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { recoveredForm } from '@/features/products/formDraft';
import { emptyForm } from '@/features/products/formModel';
import { ProductForm } from '@/features/products/ProductForm';
import { getSettings } from '@/services/settings';
import { ErrorState, Loading, useQuery } from '@/ui';

export default function NewProductScreen() {
  const router = useRouter();
  // Satış veya alış sepetinden gelindiyse kayıttan sonra sepete dönülür.
  const { barcode, back, draft } = useLocalSearchParams<{ barcode?: string; back?: string; draft?: string }>();
  const { data: settings, error, refresh } = useQuery(getSettings);
  return (
    <>
      <Stack.Screen options={{ title: 'Yeni ürün' }} />
      {settings ? (
        <ProductForm initial={emptyForm(settings, barcode)} restored={recoveredForm(draft, null)} settings={settings} onSaved={(id) => (back && router.canGoBack() ? router.back() : router.replace({ pathname: '/product/[id]', params: { id: String(id) } }))} />
      ) : error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}
    </>
  );
}
