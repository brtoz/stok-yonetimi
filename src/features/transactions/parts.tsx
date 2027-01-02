import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { formatDateTime, formatTime, toDay } from '@/lib/dates';
import { formatMoney, parseQty, qtyReading, qtyToInput } from '@/lib/numbers';
import type { SaleStatus } from '@/services/domain';
import type { PaymentState } from '@/services/purchases';
import { colors, radius, spacing, type Tone } from '@/theme';
import { Button, Icon, IconButton, Loading, MoneyField, Field, Notice, Screen, Segmented, Txt, type IconName } from '@/ui';

import { qtyStep, stepQty, type DiscountKind } from './cart';

export const SALE_TONES: Record<SaleStatus, Tone> = { completed: 'success', partially_returned: 'warning', returned: 'neutral', cancelled: 'danger' };
export const PAYMENT_TONES: Record<PaymentState, Tone> = { paid: 'success', partial: 'warning', unpaid: 'danger' };
/** Bugünse yalnızca saat */
export const whenLabel = (at: number): string => (toDay(at) === toDay() ? `Bugün ${formatTime(at)}` : formatDateTime(at));

/** − [doğrudan giriş] + ; `onRemove` verilirse en küçük adımda eksi yerine silme gösterilir. */
export function QtyStepper({ value, unit, label, onChange, onRemove, invalid, max }: {
  value: string; unit: string; label: string; onChange: (text: string) => void; onRemove?: () => void; invalid?: boolean; max?: number;
}) {
  const current = parseQty(value, unit) ?? 0;
  const atMin = current <= qtyStep(unit);
  const reading = qtyReading(value, unit);
  // Dış kap hep durur: yazarken sonradan eklenseydi alan yeniden kurulur, klavye kapanırdı.
  return (
    <View style={styles.reading}>
      <View style={[styles.stepper, invalid && { borderColor: colors.danger }]}>
        {atMin && onRemove ? <IconButton name="trash-outline" label={`${label}: kaldır`} color={colors.danger} onPress={onRemove} />
          : <IconButton name="remove" label={`${label}: azalt`} color={colors.primary} onPress={() => onChange(atMin ? '0' : stepQty(value, unit, -1))} />}
        <TextInput value={value} onChangeText={onChange} keyboardType="decimal-pad" selectTextOnFocus accessibilityLabel={`${label}: miktar`} style={styles.stepperInput} />
        <Txt variant="small">{unit}</Txt>
        <IconButton name="add" label={`${label}: artır`} color={colors.primary}
          onPress={() => { const next = stepQty(value, unit, 1); onChange(max !== undefined && (parseQty(next, unit) ?? 0) > max ? qtyToInput(max) : next); }} />
      </View>
      {reading ? <Txt variant="small" accessibilityLiveRegion="polite">{reading}</Txt> : null}
    </View>
  );
}

export function DiscountInput({ label, text, kind, onChange, error }: {
  label: string; text: string; kind: DiscountKind; onChange: (text: string, kind: DiscountKind) => void; error?: string | null;
}) {
  const common = { label, value: text, onChangeText: (t: string) => onChange(t, kind), error };
  return (
    <View style={styles.discount}>
      <View style={styles.flex}>{kind === 'amount' ? <MoneyField {...common} /> : <Field {...common} keyboardType="decimal-pad" placeholder="0" suffix="%" selectTextOnFocus />}</View>
      <View style={styles.kind}><Segmented options={[{ value: 'amount', label: '₺' }, { value: 'percent', label: '%' }]} value={kind} onChange={(k) => onChange(text, k)} /></View>
    </View>
  );
}

/** Açılır ek alan başlığı */
export function Expander({ title, value, children, initiallyOpen = false }: { title: string; value?: string; children: ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View style={{ gap: spacing.sm }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={styles.expander}>
        <Txt variant="strong" color={colors.primary} style={styles.flex}>{title}</Txt>
        {value ? <Txt variant="strong">{value}</Txt> : null}
        <Icon name={open ? 'chevron-up' : 'chevron-down'} size={18} color={colors.primary} />
      </Pressable>
      {open ? children : null}
    </View>
  );
}

export function ResultView({ title, amount, highlight, notice, message, details, again, view, extra }: {
  title: string; amount: number; highlight?: { label: string; value: string }; /** Gözden kaçmaması gereken bilgi */ notice?: string; message?: string; details?: ReactNode;
  again: { label: string; icon?: IconName; onPress: () => void }; view: { label: string; onPress: () => void }; extra?: { label: string; onPress: () => void };
}) {
  return (
    <Screen contentStyle={styles.result} footer={(
      <>
        <Button title={again.label} icon={again.icon ?? 'add'} onPress={again.onPress} />
        <Button kind="secondary" title={view.label} onPress={view.onPress} />
        {extra ? <Button kind="ghost" title={extra.label} onPress={extra.onPress} /> : null}
      </>
    )}>
      <View style={styles.resultIcon}><Icon name="checkmark" size={44} color="#12803B" /></View>
      <Txt variant="heading" accessibilityLiveRegion="polite">{title}</Txt>
      <Txt style={styles.resultAmount}>{formatMoney(amount)}</Txt>
      {highlight ? <View style={styles.highlight}><Txt color={colors.primary}>{highlight.label}</Txt><Txt style={styles.highlightValue}>{highlight.value}</Txt></View> : null}
      {notice ? <View style={styles.resultNotice}><Notice tone="warning" icon="calendar-outline" text={notice} /></View> : null}
      {message ? <Txt color={colors.textMuted} style={{ textAlign: 'center' }}>{message}</Txt> : null}
      {details ? <View style={styles.resultNotice}>{details}</View> : null}
    </Screen>
  );
}

/** Kısaltılmış liste sessizce kesilmesin: kaçının gösterildiğini yazar. */
export function ListEnd({ shown, total, onMore }: { shown: number; total: number | undefined; onMore: () => void }) {
  if (total === undefined) return <Loading />;
  if (shown === 0) return null;
  return (
    <View style={styles.listEnd}>
      <Txt variant="small">{shown < total ? `${total} kayıttan ${shown} tanesi gösteriliyor` : `${total} kaydın tamamı gösteriliyor`}</Txt>
      {shown < total ? <Button kind="secondary" title="Daha fazla göster" onPress={onMore} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, backgroundColor: colors.background, paddingRight: 0 },
  stepperInput: { minWidth: 44, width: 56, minHeight: 44, textAlign: 'center', fontSize: 17, fontWeight: '700', color: colors.text, padding: 0, outlineStyle: 'solid', outlineWidth: 0 },
  reading: { gap: 4, alignItems: 'flex-end' },
  discount: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  kind: { width: 104, paddingTop: 24 },
  expander: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44 },
  result: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' },
  resultIcon: { width: 88, height: 88, borderRadius: 44, backgroundColor: colors.successSoft, alignItems: 'center', justifyContent: 'center' },
  resultAmount: { fontSize: 34, fontWeight: '700', color: colors.text, fontVariant: ['tabular-nums'] },
  resultNotice: { alignSelf: 'stretch' },
  highlight: { alignItems: 'center', backgroundColor: colors.primarySoft, borderRadius: radius.lg, paddingVertical: spacing.lg, paddingHorizontal: 36 },
  highlightValue: { fontSize: 28, fontWeight: '700', color: colors.primary },
  listEnd: { alignItems: 'center', gap: spacing.sm, padding: spacing.lg },
});
