import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { ANALYSES, isAnalysisType, type AnalysisType } from '@/features/analysis/catalog';
import { loadAnalysis } from '@/features/analysis/load';
import { ExportButton } from '@/features/reports/ExportButton';
import { ReportList } from '@/features/reports/ReportList';
import { addDays, toDay } from '@/lib/dates';
import { spacing } from '@/theme';
import {
  BranchFilter, Chip, ChipRow, EmptyState, ErrorState, Loading, Notice, RangePicker, Screen, Segmented, Txt, useQuery, type RangeValue,
} from '@/ui';

export default function AnalysisScreen() {
  const { type, branch } = useLocalSearchParams<{ type: string; branch?: string }>();
  const router = useRouter();
  if (!isAnalysisType(type)) {
    return (
      <Screen>
        <Stack.Screen options={{ title: 'Analiz' }} />
        <EmptyState title="Analiz bulunamadı" action={{ label: 'Analizlere dön', onPress: () => router.replace('/analysis') }} />
      </Screen>
    );
  }
  return <Analysis key={type} type={type} initialBranch={Number(branch) || null} />;
}

/** Takvim ayı, ayın ilk günlerinde analiz edilecek veri bırakmaz; bu yüzden son 30 günle açılır. */
const last30Days = (): RangeValue => ({ period: 'custom', range: { from: addDays(toDay(), -29), to: toDay() } });

const DayChips = ({ label, values, value, onChange }: { label: string; values: number[]; value: number; onChange: (days: number) => void }) => (
  <View style={{ gap: spacing.xs }}>
    <Txt variant="small">{label}</Txt>
    <ChipRow>{values.map((n) => <Chip key={n} label={`${n} gün`} selected={n === value} onPress={() => onChange(n)} />)}</ChipRow>
  </View>
);

function Analysis({ type, initialBranch }: { type: AnalysisType; initialBranch: number | null }) {
  const info = ANALYSES[type];
  const [branch, setBranch] = useState(initialBranch);
  const [range, setRange] = useState<RangeValue>(last30Days);
  const [metric, setMetric] = useState<'revenue' | 'profit'>('revenue');
  const [window, setWindow] = useState(30);
  const [targetDays, setTargetDays] = useState(14);
  const [idleDays, setIdleDays] = useState(30);
  const { data, error, refresh } = useQuery(
    (db) => loadAnalysis(db, type, { range: range.range, branchId: branch ?? undefined, metric, window, targetDays, idleDays }),
    [type, branch, range.range.from, range.range.to, metric, window, targetDays, idleDays]);
  return (
    <Screen scroll={false}>
      <Stack.Screen options={{ title: info.title }} />
      {error ? <ErrorState message={error} onRetry={refresh} /> : !data ? <Loading /> : (
        <ReportList
          result={data}
          top={(
            <>
              <BranchFilter value={branch} onChange={setBranch} />
              {info.ranged ? <RangePicker value={range} onChange={setRange} /> : null}
              {type === 'abc' ? <Segmented options={[{ value: 'revenue', label: 'Ciroya göre' }, { value: 'profit', label: 'Kâra göre' }]} value={metric} onChange={setMetric} /> : null}
              {type === 'reorder' ? <DayChips label="Satış ortalaması" values={[14, 30, 60, 90]} value={window} onChange={setWindow} /> : null}
              {type === 'reorder' ? <DayChips label="Stok kaç gün yetsin?" values={[7, 14, 30, 60]} value={targetDays} onChange={setTargetDays} /> : null}
              {type === 'slow' ? <DayChips label="Satılmadan geçen süre" values={[15, 30, 60, 90, 180]} value={idleDays} onChange={setIdleDays} /> : null}
              <Notice text={data.definition} />
              {data.empty ? null : <ExportButton doc={{ ...data.doc, notes: [data.definition, ...data.doc.notes] }} />}
            </>
          )}
        />
      )}
    </Screen>
  );
}
