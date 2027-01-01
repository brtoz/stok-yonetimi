import { StyleSheet, View } from 'react-native';

import { toDay } from '@/lib/dates';
import { maskTime } from '@/services/notifications';
import { earliestSaleDay } from '@/services/sales';
import { colors, spacing } from '@/theme';
import { Button, DateField, Field, Txt } from '@/ui';

import { BACKDATE_NOW, type MomentInput } from './moment';

/** Unutulan satışın günü ve saati; boş bırakılırsa satış kayıt anına yazılır. */
export function MomentField({ value, error, onChange }: { value: MomentInput; error: string | null; onChange: (value: MomentInput) => void }) {
  const today = toDay();
  const changed = value.time !== '' || (value.day !== '' && value.day !== today);
  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <View style={styles.day}><DateField label="Gün" value={value.day || today} min={earliestSaleDay()} max={today} onChange={(day) => onChange({ ...value, day: day === today ? '' : day })} /></View>
        <View style={styles.time}><Field label="Saat" value={value.time} onChangeText={(time) => onChange({ ...value, time: maskTime(time) })} placeholder={value.day ? 'SS:DD' : 'Şimdi'} keyboardType="number-pad" maxLength={5} selectTextOnFocus /></View>
      </View>
      {error ? <Txt variant="small" color={colors.danger} accessibilityLiveRegion="polite">{error}</Txt> : changed ? null : <Txt variant="small">Girmeyi unuttuğunuz satışı, yapıldığı güne yazmak için tarihi değiştirin.</Txt>}
      {changed ? <Button kind="ghost" title="Bugün, şimdi olarak kaydet" onPress={() => onChange(BACKDATE_NOW)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  day: { flex: 3 },
  time: { flex: 2 },
});
