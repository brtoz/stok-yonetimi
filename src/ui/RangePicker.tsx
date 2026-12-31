import { View } from 'react-native';

import { addDays, formatRange, fromDay, periodRange, toDay, type DayRange, type Period } from '@/lib/dates';
import { colors, spacing } from '@/theme';

import { IconButton, Segmented, Txt } from './base';
import { DateField } from './form';

export interface RangeValue { period: Period | 'custom'; range: DayRange }
export const initialRange = (period: Period): RangeValue => ({ period, range: periodRange(period) });

const OPTIONS = [
  { value: 'day', label: 'Gün' }, { value: 'week', label: 'Hafta' }, { value: 'month', label: 'Ay' }, { value: 'year', label: 'Yıl' }, { value: 'custom', label: 'Özel' },
] as const;

/** Gün / hafta / ay / yıl / özel aralık seçimi; oklar önceki ve sonraki döneme geçer. */
export function RangePicker({ value, onChange }: { value: RangeValue; onChange: (value: RangeValue) => void }) {
  const { period, range } = value;
  const shift = (direction: 1 | -1) => {
    if (period === 'custom') return;
    onChange({ period, range: periodRange(period, direction === 1 ? addDays(range.to, 1) : addDays(range.from, -1)) });
  };
  const atEnd = range.to >= toDay();
  return (
    <View style={{ gap: spacing.sm }}>
      <Segmented options={[...OPTIONS]} value={period} onChange={(p) => onChange(p === 'custom' ? { period: p, range } : { period: p, range: periodRange(p, range.to < toDay() ? range.from : toDay()) })} />
      {period === 'custom' ? (
        <View style={{ flexDirection: 'row', gap: spacing.sm }}>
          <View style={{ flex: 1 }}><DateField label="Başlangıç" value={range.from} max={range.to} onChange={(from) => onChange({ period, range: { ...range, from } })} /></View>
          <View style={{ flex: 1 }}><DateField label="Bitiş" value={range.to} min={range.from} onChange={(to) => onChange({ period, range: { ...range, to } })} /></View>
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <IconButton name="chevron-back" label="Önceki dönem" onPress={() => shift(-1)} />
          <Txt variant="strong">{period === 'year' ? fromDay(range.from).getFullYear() : formatRange(range)}</Txt>
          {atEnd ? <View style={{ width: 44 }} /> : <IconButton name="chevron-forward" label="Sonraki dönem" color={colors.text} onPress={() => shift(1)} />}
        </View>
      )}
    </View>
  );
}
