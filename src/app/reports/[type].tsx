import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';

import { isReportType, REPORTS, type ReportType } from '@/features/reports/catalog';
import { ExportButton } from '@/features/reports/ExportButton';
import { loadReport, type ProductOrder } from '@/features/reports/load';
import { ReportList } from '@/features/reports/ReportList';
import { BranchFilter, EmptyState, ErrorState, initialRange, Loading, Notice, RangePicker, Screen, Segmented, useQuery } from '@/ui';

const ORDERS: { value: ProductOrder; label: string }[] = [
  { value: 'revenue', label: 'Ciro' }, { value: 'best', label: 'En çok satılan' }, { value: 'worst', label: 'En az satılan' },
];

export default function ReportScreen() {
  const { type, branch } = useLocalSearchParams<{ type: string; branch?: string }>();
  const router = useRouter();
  if (!isReportType(type)) {
    return (
      <Screen>
        <Stack.Screen options={{ title: 'Rapor' }} />
        <EmptyState title="Rapor bulunamadı" action={{ label: 'Raporlara dön', onPress: () => router.replace('/reports') }} />
      </Screen>
    );
  }
  return <Report key={type} type={type} initialBranch={Number(branch) || null} />;
}

function Report({ type, initialBranch }: { type: ReportType; initialBranch: number | null }) {
  const [branch, setBranch] = useState(initialBranch);
  const [range, setRange] = useState(() => initialRange(REPORTS[type].period));
  const [order, setOrder] = useState<ProductOrder>('revenue');
  const { data, error, refresh } = useQuery((db) => loadReport(db, type, { ...range.range, branchId: branch ?? undefined }, order), [type, branch, range.range.from, range.range.to, order]);
  const controls = (
    <>
      {type === 'branches' || type === 'receivables' ? null : <BranchFilter value={branch} onChange={setBranch} />}
      {type === 'expiry' || type === 'receivables' ? null : <RangePicker value={range} onChange={setRange} />}
      {type === 'products' ? <Segmented options={ORDERS} value={order} onChange={setOrder} /> : null}
      {type === 'stock' ? <Notice text="Stok değerleri şu anki durumu gösterir. Dönem yalnızca stok hareketlerini etkiler." /> : null}
    </>
  );
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: data?.doc.title.split(' – ')[0] ?? REPORTS[type].title }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : !data ? <Loading />
        : <ReportList result={data} top={<>{controls}{data.empty ? null : <ExportButton doc={data.doc} />}</>} />}
    </Screen>
  );
}
