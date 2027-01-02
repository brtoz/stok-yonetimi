import { Stack, useLocalSearchParams, useRouter } from 'expo-router';

import { coverage, dayEndBranch, dayEndReport, differenceText } from '@/features/reports/dayEnd';
import { ExportButton } from '@/features/reports/ExportButton';
import { getBranchLabel } from '@/features/reports/queries';
import { ReportList } from '@/features/reports/ReportList';
import { formatDateTime, formatDay } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { getClosing } from '@/services/dayEnd';
import { getSettings } from '@/services/settings';
import { Card, EmptyState, ErrorState, InfoRow, Loading, Notice, Screen, Txt, useQuery } from '@/ui';

/** Arşivlenmiş gün sonu: yalnızca saklanan kopyadan çizilir, yeniden hesaplanmaz. */
export default function ClosingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { data, error, refresh } = useQuery(async (db) => {
    const closing = await getClosing(db, Number(id) || 0);
    if (!closing) return null;
    const branch = dayEndBranch(closing.data, (await getBranchLabel(db)) !== undefined);
    return { closing, branch, result: dayEndReport(closing.data, { branch, businessName: (await getSettings(db)).businessName, closing, createdAt: closing.created_at }) };
  }, [id]);
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: 'Arşivlenen gün sonu' }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : data === undefined ? <Loading />
        : data === null ? <EmptyState icon="archive-outline" title="Arşiv kaydı bulunamadı" action={{ label: 'Arşivi aç', onPress: () => router.replace('/day-end/archive') }} /> : (
          <ReportList result={data.result} top={(
            <>
              <Card style={{ gap: 0 }}>
                <Txt variant="heading">{formatDay(data.closing.day)}</Txt>
                {data.branch ? <InfoRow label="Şube" value={data.branch} /> : null}
                <InfoRow label="Revizyon" value={String(data.closing.revision)} />
                <InfoRow label="Arşivlenme" value={formatDateTime(data.closing.created_at)} />
                <InfoRow label="Kapsanan aralık" value={coverage(data.closing.data)} />
                <InfoRow label="Saat dilimi" value={data.closing.time_zone} />
                {data.closing.data.cash ? <InfoRow label="Kasada olması gereken nakit" value={formatMoney(data.closing.data.cash.expected)} /> : null}
                <InfoRow label="POS farkı" value={data.closing.data.posDifference === null ? 'Rapor yoktu' : differenceText(data.closing.data.posDifference)} />
                {data.closing.note ? <InfoRow label="Not" value={data.closing.note} /> : null}
              </Card>
              {data.closing.created_at < data.closing.range_end ? <Notice tone="warning" text="Bu rapor gün bitmeden alındı. Arşivlendikten sonraki kayıtları içermez." /> : null}
              <ExportButton doc={data.result.doc} />
            </>
          )} />
        )}
    </Screen>
  );
}
