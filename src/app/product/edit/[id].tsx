import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { recoveredForm } from '@/features/products/formDraft';
import { formFromProduct, getFifoCost } from '@/features/products/formModel';
import { ProductForm } from '@/features/products/ProductForm';
import { getBarcodes, getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { listMovements } from '@/services/stock';
import { EmptyState, ErrorState, Loading, useQuery } from '@/ui';

export default function EditProductScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; draft?: string }>();
  const id = Number(params.id);
  const { data, error, refresh } = useQuery(async (db) => ({
    product: await getProduct(db, id), barcodes: await getBarcodes(db, id), settings: await getSettings(db),
    fifoCost: await getFifoCost(db, id), hasMovements: (await listMovements(db, { productId: id, limit: 1 })).length > 0,
  }), [id]);
  const close = () => (router.canGoBack() ? router.back() : router.replace({ pathname: '/product/[id]', params: { id: String(id) } }));
  return (
    <>
      <Stack.Screen options={{ title: 'Ürünü düzenle' }} />
      {data?.product ? (
        <ProductForm initial={formFromProduct(data.product, data.barcodes)} restored={recoveredForm(params.draft, id)} settings={data.settings} product={data.product} unitLocked={data.hasMovements} fifoCost={data.fifoCost} onSaved={close} />
      ) : error ? <ErrorState message={error} onRetry={() => void refresh()} />
        : data ? <EmptyState icon="cube-outline" title="Ürün bulunamadı" action={{ label: 'Ürünlere dön', onPress: () => router.replace('/products') }} /> : <Loading />}
    </>
  );
}
