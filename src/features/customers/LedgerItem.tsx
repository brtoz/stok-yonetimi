import { Pressable, StyleSheet, View } from 'react-native';

import { whenLabel } from '@/features/transactions/parts';
import { formatDayShort } from '@/lib/dates';
import { formatMoney } from '@/lib/numbers';
import { ledgerTitle, type LedgerRow } from '@/services/customers';
import { PAYMENT_LABELS, type CustomerFactKind } from '@/services/domain';
import { colors, radius, spacing, toneColors, type Tone } from '@/theme';
import { Icon, Txt, type IconName } from '@/ui';

import { balanceText } from './labels';

const LOOK: Partial<Record<CustomerFactKind, { icon: IconName; tone: Tone }>> = {
  sale: { icon: 'cart-outline', tone: 'primary' }, return: { icon: 'return-down-back-outline', tone: 'neutral' },
  collection: { icon: 'cash-outline', tone: 'success' }, opening: { icon: 'book-outline', tone: 'neutral' }, correction: { icon: 'create-outline', tone: 'neutral' }, payback: { icon: 'arrow-undo-outline', tone: 'warning' },
};
const CANCEL = { icon: 'close-circle-outline' as const, tone: 'danger' as const };

/** Defter satırı: borcu artıran tutar +, azaltan −; altında o satırdan sonraki bakiye */
export function LedgerItem({ row, multi, first, last, onPress }: { row: LedgerRow; first: boolean; last: boolean; multi: boolean; onPress: () => void }) {
  const { icon, tone } = LOOK[row.kind] ?? CANCEL;
  const paid = row.kind === 'sale' && row.sale_total! > row.amount ? `Satış ${formatMoney(row.sale_total!)}, ${formatMoney(row.sale_total! - row.amount)} peşin` : null;
  // Devirde saat uydurmadır; yalnızca gün yazılır.
  const when = row.kind === 'opening' ? formatDayShort(row.day) : whenLabel(row.at);
  const details = [when, row.payment_method && PAYMENT_LABELS[row.payment_method], multi && row.branch_name].filter(Boolean).join(' · ');
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, first && styles.first, last && styles.last, pressed && { opacity: 0.6 }]}>
      <View style={[styles.icon, { backgroundColor: toneColors[tone].bg }]}><Icon name={icon} size={20} color={toneColors[tone].fg} /></View>
      <View style={styles.flex}>
        <Txt variant="strong">{ledgerTitle(row)}{row.cancelled ? <Txt variant="small" color={colors.danger}> iptal edildi</Txt> : null}</Txt>
        <Txt variant="small">{details}</Txt>
        {row.items || paid || row.note ? <Txt variant="small" numberOfLines={2}>{paid ?? row.items ?? row.note}</Txt> : null}
      </View>
      <View style={styles.amounts}>
        <Txt variant="strong" color={row.amount < 0 ? toneColors.success.fg : undefined} style={[styles.tabular, !!row.cancelled && styles.struck]}>{row.amount > 0 ? '+' : ''}{formatMoney(row.amount)}</Txt>
        <Txt variant="small" style={styles.tabular}>{balanceText(row.balance)}</Txt>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 64, paddingVertical: spacing.sm, paddingHorizontal: spacing.md, backgroundColor: colors.card, borderWidth: 1, borderTopWidth: 0, borderColor: colors.border },
  first: { borderTopWidth: 1, borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg },
  last: { borderBottomLeftRadius: radius.lg, borderBottomRightRadius: radius.lg },
  icon: { width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  amounts: { alignItems: 'flex-end', maxWidth: '45%' },
  tabular: { fontVariant: ['tabular-nums'], textAlign: 'right' },
  struck: { textDecorationLine: 'line-through', opacity: 0.6 },
});
