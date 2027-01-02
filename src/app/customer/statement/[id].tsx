import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { statementReport } from '@/features/customers/statement';
import { ExportButton } from '@/features/reports/ExportButton';
import { ReportList } from '@/features/reports/ReportList';
import { addDays, toDay } from '@/lib/dates';
import { getCustomer, getStatement } from '@/services/customers';
import { getSettings } from '@/services/settings';
import { EmptyState, ErrorState, Loading, RangePicker, Screen, Txt, useBranches, useQuery, type RangeValue } from '@/ui';

export default function StatementScreen() {
  const id = Number(useLocalSearchParams<{ id: string }>().id);
  const multi = useBranches()?.multi ?? false;
  const [chosen, setRange] = useState<RangeValue | null>(null);
  const { data, error, refresh } = useQuery(async (db) => {
    // Açılışta en az 30 gün; daha eski açık borç varsa onun gününden başlar.
    const oldest = chosen ? null : (await getCustomer(db, id))?.oldest_debt_day;
    const month = addDays(toDay(), -30);
    const value: RangeValue = chosen ?? { period: 'custom', range: { from: oldest && oldest < month ? oldest : month, to: toDay() } };
    const statement = await getStatement(db, id, value.range);
    return { value, report: statement && statementReport(statement, { businessName: (await getSettings(db)).businessName, multi, createdAt: Date.now() }), name: statement?.customer.name };
  }, [id, chosen, multi]);
  const title = <Stack.Screen options={{ title: 'Hesap özeti' }} />;
  if (!data) return <Screen>{title}{error ? <ErrorState message={error} onRetry={() => void refresh()} /> : <Loading />}</Screen>;
  if (!data.report) return <Screen>{title}<EmptyState title="Müşteri bulunamadı" action={{ label: 'Veresiye defteri', onPress: () => router.replace('/customers') }} /></Screen>;
  return (
    <Screen scroll={false}>
      {title}
      <ReportList result={data.report} top={(
        <>
          <Txt variant="heading">{data.name}</Txt>
          <RangePicker value={chosen ?? data.value} onChange={setRange} />
          {data.report.empty ? null : <ExportButton doc={data.report.doc} />}
        </>
      )} />
    </Screen>
  );
}
