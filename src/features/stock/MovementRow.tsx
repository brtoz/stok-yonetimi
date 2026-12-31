import { Pressable, StyleSheet, View } from 'react-native';

import { formatDateTime } from '@/lib/dates';
import { formatQty } from '@/lib/numbers';
import { MOVEMENT_LABELS, type MovementType } from '@/services/domain';
import type { StockMovement } from '@/services/stock';
import { colors, radius, spacing, toneColors } from '@/theme';
import { Icon, Txt } from '@/ui';

const ICONS: Record<MovementType, string> = {
  purchase: 'cart-outline', sale: 'pricetag-outline', sale_cancel: 'arrow-undo-outline', return_in: 'arrow-undo-outline', return_out: 'arrow-redo-outline',
  manual_in: 'add-outline', manual_out: 'remove-outline', count_surplus: 'clipboard-outline', count_shortage: 'clipboard-outline',
  waste: 'trash-outline', transfer_in: 'enter-outline', transfer_out: 'exit-outline',
};

/** `showBranch`: birden çok şube varken hareketin şubesi ve o şubede kalan yazılır. */
export function MovementRow({ movement: m, showProduct, showBranch, onPress }: { movement: StockMovement; showProduct: boolean; showBranch?: boolean; onPress?: () => void }) {
  const incoming = m.quantity > 0;
  const tone = toneColors[incoming ? 'success' : m.movement_type === 'waste' || m.movement_type === 'count_shortage' ? 'danger' : 'neutral'];
  const label = MOVEMENT_LABELS[m.movement_type];
  const quantity = `${incoming ? '+' : ''}${formatQty(m.quantity, m.unit)}`;
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={`${showProduct ? `${m.product_name}, ` : ''}${label}, ${quantity}`}
      disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}>
      <View style={[styles.icon, { backgroundColor: tone.bg }]}><Icon name={ICONS[m.movement_type]} size={20} color={tone.fg} /></View>
      <View style={{ flex: 1 }}>
        <Txt variant="strong" numberOfLines={1}>{showProduct ? m.product_name : label}</Txt>
        <Txt variant="small">{showProduct ? `${label} · ` : ''}{formatDateTime(m.created_at)}{showBranch ? ` · ${m.branch_name}` : ''}</Txt>
        {m.description ? <Txt variant="small" numberOfLines={2}>{m.description}</Txt> : null}
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Txt variant="strong" color={tone.fg} style={styles.number}>{quantity}</Txt>
        <Txt variant="small" style={styles.number}>Kalan {formatQty(showBranch ? m.branch_stock_after : m.stock_after)}</Txt>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 64, padding: spacing.md, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  number: { fontVariant: ['tabular-nums'] },
});
