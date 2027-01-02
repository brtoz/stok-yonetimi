import { Modal, Pressable, StyleSheet, View } from 'react-native';

import { colors, radius, spacing, TOUCH } from '@/theme';
import { Button, Icon, Txt } from '@/ui';

const STEPS = ['Dosya', 'Sütunlar', 'Önizleme', 'Sonuç'];
/** Sihirbazın neresinde olunduğu; dokunulmaz, geri gitmek için geri düğmesi kullanılır. */
export const StepBar = ({ current }: { current: 0 | 1 | 2 | 3 }) => (
  <View style={styles.steps} accessible accessibilityLabel={`Adım ${current + 1} / ${STEPS.length}: ${STEPS[current]}`}>
    {STEPS.map((label, i) => (
      <View key={label} style={styles.step}>
        <View style={[styles.stepLine, i <= current && { backgroundColor: colors.primary }]} />
        <Txt variant="small" color={i === current ? colors.primary : undefined} style={i === current && styles.bold}>{label}</Txt>
      </View>
    ))}
  </View>
);

export function Progress({ label, ratio }: { label: string; ratio: number }) {
  const percent = Math.round(ratio * 100);
  return (
    <View style={styles.progress} accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: percent }}>
      <View style={styles.progressText}>
        <Txt variant="small" style={styles.flex}>{label}</Txt>
        <Txt variant="small">%{percent}</Txt>
      </View>
      <View style={styles.track}><View style={[styles.fill, { width: `${percent}%` }]} /></View>
    </View>
  );
}

/** Kayıt sürerken ekranı kapatır; durdurulursa hiçbir şey yazılmamış olur. */
export function SavingDialog({ ratio, onStop }: { ratio: number | null; onStop: () => void }) {
  return (
    <Modal visible={ratio !== null} transparent animationType="fade" onRequestClose={() => undefined} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.backdrop}>
        <View style={styles.dialog} accessibilityViewIsModal>
          <Txt variant="heading">Ürünler kaydediliyor</Txt>
          <Txt color={colors.textMuted}>Uygulamadan çıkmayın, ekranı kapatmayın. Kayıt yarıda kalırsa hiçbir ürün eklenmez, yeniden başlatabilirsiniz.</Txt>
          <Progress label={(ratio ?? 0) < 1 ? 'Kaydediliyor' : 'Tamamlanıyor'} ratio={ratio ?? 0} />
          <Button kind="ghost" title="Durdur" onPress={onStop} />
        </View>
      </View>
    </Modal>
  );
}

export const Radio = ({ label, description, selected, onPress }: { label: string; description: string; selected: boolean; onPress: () => void }) => (
  <Pressable accessibilityRole="radio" accessibilityLabel={`${label}. ${description}`} accessibilityState={{ checked: selected }} onPress={onPress} style={styles.radio}>
    <Icon name={selected ? 'radio-button-on' : 'radio-button-off'} color={selected ? colors.primary : colors.textMuted} />
    <View style={styles.flex}>
      <Txt variant="strong">{label}</Txt>
      <Txt variant="small">{description}</Txt>
    </View>
  </Pressable>
);

const styles = StyleSheet.create({
  flex: { flex: 1 },
  bold: { fontWeight: '700' },
  steps: { flexDirection: 'row', gap: spacing.sm },
  step: { flex: 1, gap: 6 },
  stepLine: { height: 4, borderRadius: 2, backgroundColor: colors.border },
  progress: { gap: 6 },
  progressText: { flexDirection: 'row', gap: spacing.sm },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.primary },
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.45)', alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  dialog: { width: '100%', maxWidth: 420, backgroundColor: colors.card, borderRadius: radius.lg, padding: spacing.xl, gap: spacing.md },
  radio: { minHeight: TOUCH, flexDirection: 'row', gap: spacing.md, alignItems: 'center', paddingVertical: spacing.xs },
});
