import { router, Stack, useLocalSearchParams } from 'expo-router';

import { TransferForm } from '@/features/branches/TransferForm';
import { getStockByBranch, listBranches } from '@/services/branches';
import { getProduct } from '@/services/products';
import { getSettings } from '@/services/settings';
import { EmptyState, ErrorState, Loading, Screen, useQuery } from '@/ui';

export default function NewTransfer() {
  const params = useLocalSearchParams<{ productId?: string; from?: string; to?: string }>();
  const { data, error, refresh } = useQuery(async (db) => {
    const branches = await listBranches(db);
    // `to` ile gelinirse (satışta eksik kalan ürün) malın en çok bulunduğu şubeden başlanır
    const to = branches.find((b) => b.id === Number(params.to))?.id;
    const source = to && params.productId
      ? (await getStockByBranch(db, Number(params.productId))).filter((s) => s.branch_id !== to && s.quantity > 0).sort((a, b) => b.quantity - a.quantity)[0]?.branch_id : undefined;
    const wanted = source ?? (Number(params.from) || (await getSettings(db)).activeBranchId);
    const from = (branches.find((b) => b.id === wanted) ?? branches[0]).id;
    return { branches, from, to: to === from ? undefined : to, product: params.productId ? await getProduct(db, Number(params.productId), from) : null };
  }, [params.productId, params.from, params.to]);
  if (data && data.branches.length > 1) return <TransferForm branches={data.branches} initialFrom={data.from} initialTo={data.to} initialProduct={data.product ?? undefined} />;
  return (
    <Screen>
      <Stack.Screen options={{ title: 'Yeni transfer' }} />
      {data ? <EmptyState icon="swap-horizontal-outline" title="Transfer için ikinci bir yer gerekir" message="Bir şube veya depo daha ekleyin; sonra ürünleri aralarında aktarabilirsiniz." action={{ label: 'Şube veya depo ekle', onPress: () => router.push('/branch/new') }} />
        : error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}
    </Screen>
  );
}
