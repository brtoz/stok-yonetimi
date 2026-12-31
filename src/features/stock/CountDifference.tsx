import { StyleSheet, View } from 'react-native';

import { formatQty } from '@/lib/numbers';
import { colors, spacing } from '@/theme';
import { Txt } from '@/ui';

const differenceColor = (value: number) => (value === 0 ? colors.textMuted : value > 0 ? '#12803B' : colors.danger);
export const formatDifference = (value: number, unit?: string) => (value === 0 ? 'Fark yok' : `${value > 0 ? '+' : ''}${formatQty(value, unit)}`);

/** Sistem / sayılan / fark üçlüsü */
export function CountDifference({ system, counted, unit }: { system: number; counted: number | null; unit: string }) {
  const diff = counted === null ? null : counted - system;
  return (
    <View style={styles.row}>
      <Cell label="Sistemde" value={formatQty(system, unit)} />
      <Cell label="Sayılan" value={counted === null ? '—' : formatQty(counted, unit)} />
      <Cell label="Fark" value={diff === null ? '—' : diff === 0 ? 'Yok' : formatDifference(diff, unit)} color={diff === null ? undefined : differenceColor(diff)} />
    </View>
  );
}
const Cell = ({ label, value, color }: { label: string; value: string; color?: string }) => (
  <View style={{ flex: 1 }}>
    <Txt variant="small">{label}</Txt>
    <Txt variant="strong" color={color} style={{ fontVariant: ['tabular-nums'] }}>{value}</Txt>
  </View>
);
const styles = StyleSheet.create({ row: { flexDirection: 'row', gap: spacing.sm } });
